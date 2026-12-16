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
// since glyphsLib does not write them.

/** public.markColor for each label, as glyphsLib's GLYPHS_COLORS. */
export const LABEL_COLORS = [
  '0.85,0.26,0.06,1', '0.99,0.62,0.11,1', '0.65,0.48,0.2,1', '0.97,1,0,1',
  '0.67,0.95,0.38,1', '0.04,0.57,0.04,1', '0,0.67,0.91,1', '0.18,0.16,0.78,1',
  '0.5,0.09,0.79,1', '0.98,0.36,0.67,1', '0.75,0.75,0.75,1', '0.25,0.25,0.25,1',
];

/** The label a public.markColor names, or null when it is not one of the twelve. @param {unknown} color */
export function labelOfColor(color) {
  const i = LABEL_COLORS.indexOf(String(color ?? '').replace(/\s+/g, ''));
  return i < 0 ? null : i;
}
