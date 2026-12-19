// A glyph's organising properties, as Glyphs has them: a colour label, tags and a note. They change
// nothing in the font that is built; they sort, filter and remind.
//
//   glyph.label  0-11 | absent     one of Glyphs' twelve colour labels, by number
//   glyph.tags   string[] | absent several words, kept in the order given, no repeats
//   glyph.note   string | absent   any text
//
// Glyphs 4 Handbook (https://handbook.glyphsapp.com/single-page, read 10 December 2026), Font View >
// Glyph Properties: Color Label (twelve labels, numbers 0 to 11), Tags, Note.
// In a UFO the label is public.markColor, written as glyphsLib writes it: the RGBA string of
// GLYPHS_COLORS[label] (glyphsLib builder/constants.py and builder/glyph.py, main branch, read
// 15 December 2026); a markColor that is not one of the twelve stays in the glyph's lib as it was.
// The note is the glif's own <note> element (glyphsLib does the same); tags are com.stemma.tags,
// since glyphsLib does not write them to a UFO. In a Glyphs 3 file they are the glyph's `tags`
// list, which glyphsLib's GSGlyph reads and writes (classes.py, main branch, read 16 December 2026).
// A .glyphs `color` that is an RGBA list becomes a markColor and goes back as one, as glyphsLib's
// to_ufo_glyph_roundtripping and _to_glyphs_color do (builder/glyph.py, main branch, read
// 16 December 2026): markColorOfRgba and rgbaOfMarkColor.

/** public.markColor for each label, as glyphsLib's GLYPHS_COLORS. */
export const LABEL_COLORS = [
  '0.85,0.26,0.06,1', '0.99,0.62,0.11,1', '0.65,0.48,0.2,1', '0.97,1,0,1',
  '0.67,0.95,0.38,1', '0.04,0.57,0.04,1', '0,0.67,0.91,1', '0.18,0.16,0.78,1',
  '0.5,0.09,0.79,1', '0.98,0.36,0.67,1', '0.75,0.75,0.75,1', '0.25,0.25,0.25,1',
];

/** Each label's colour by name, as Glyphs' scripting reference lists glyph.color (https://docu.glyphsapp.com/, read 18 December 2026). */
export const LABEL_NAMES = ['red', 'orange', 'brown', 'yellow', 'light green', 'dark green', 'light blue', 'dark blue', 'purple', 'magenta', 'light gray', 'charcoal'];

/** A label's colour for a stylesheet, or null when it is not one of the twelve. @param {number | undefined} label @returns {string | null} */
export function labelCss(label) {
  const c = LABEL_COLORS[label ?? -1];
  return c ? `rgb(${c.split(',').slice(0, 3).map((x) => `${Math.round(Number(x) * 100)}%`).join(' ')})` : null;
}

/** The label a public.markColor names, or null when it is not one of the twelve. @param {unknown} color */
export function labelOfColor(color) {
  const i = LABEL_COLORS.indexOf(String(color ?? '').replace(/\s+/g, ''));
  return i < 0 ? null : i;
}

/** Characters XML 1.0 refuses, so a .glif note cannot hold them (tab, line feed and carriage return are allowed). */
export const NOTE_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
/** A tag is one line: no control character at all. */
export const TAG_CONTROL = /[\u0000-\u001F\u007F]/;

/**
 * A Glyphs RGBA colour, four whole numbers 0-255, as a public.markColor: 0 and 255 written as 0 and 1,
 * the rest to three places (glyphsLib's to_ufo_glyph_roundtripping). null when it is not one.
 * @param {unknown} rgba
 */
export function markColorOfRgba(rgba) {
  if (!Array.isArray(rgba) || rgba.length !== 4) return null;
  const v = rgba.map((x) => (typeof x === 'number' || (typeof x === 'string' && /^\d+$/.test(x)) ? Number(x) : NaN));
  if (!v.every((x) => Number.isInteger(x) && x >= 0 && x < 256)) return null;
  return v.map((x) => (x === 0 ? '0' : x === 255 ? '1' : (x / 255).toFixed(3))).join(',');
}

/**
 * A public.markColor that is not a label, as a Glyphs RGBA colour: each part times 255, rounded
 * (glyphsLib's _to_glyphs_color). null when it is not four numbers from 0 to 1.
 * @param {unknown} color
 */
export function rgbaOfMarkColor(color) {
  const parts = String(color ?? '').split(',').map((p) => p.trim());
  if (parts.length !== 4 || parts.some((p) => !/^(\d+\.?\d*|\.\d+)$/.test(p))) return null;
  const v = parts.map(Number);
  return v.every((x) => x <= 1) ? v.map((x) => Math.round(x * 255)) : null;
}

/** A .glyphs colour label: a whole number 0-11, given as a number or its digits. null otherwise. @param {unknown} color */
export function labelOfGlyphsColor(color) {
  if (typeof color !== 'number' && !(typeof color === 'string' && /^\d+$/.test(color))) return null;
  const n = Number(color);
  return Number.isInteger(n) && n >= 0 && n < LABEL_COLORS.length ? n : null;
}
