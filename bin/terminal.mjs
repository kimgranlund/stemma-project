// What the stemma binary prints for a person, without escape characters and direction marks. A family, a master, a
// glyph or a file can be named with any character, and a font folder may come from anyone. Two kinds of character go:
//
//   - Controls (\p{Cc}, with the line and paragraph separators). ESC and U+009B start a terminal command that can
//     clear the screen, set the window's title or colour what follows (CWE-150). Each becomes a space.
//   - Marks that show nothing: the format characters (\p{Cf}) that Unicode lists as Default_Ignorable_Code_Point.
//     Among them are all twelve Bidi_Control characters, which can show a line in another order than it is
//     written (CVE-2021-42574), and the zero-width space, word joiner, byte order mark, soft hyphen and tag
//     characters, which make two names look alike. Each is dropped.
//
// What other scripts need stays: the zero-width non-joiner and joiner (without the first, a Persian name is another
// word: UTS #55, revision 5) and the Mongolian vowel separator, which shape the letters beside them, every combining
// mark and variation selector, and the signs that are format characters but show, such as U+0600 (Prepended_Concatenation_Mark).
// Arabic and Hebrew letters carry their own direction, so a name reads right to left without the direction marks.
//
// Some characters that show nothing are no format characters, and stay too, so two names that differ only by one
// still look alike:
//
//   - The Hangul choseong and jungseong fillers (U+115F, U+1160) stand in for a missing part of a Korean syllable
//     (chapter 3, D124 and D127). For the compatibility fillers (U+3164, U+FFA0) no source was found that says a
//     name never needs them.
//   - The unassigned code points of Default_Ignorable_Code_Point (U+2065, U+FFF0 to U+FFF8, and those in U+E0000 to
//     U+E0FFF) are kept for future format characters (section 5.21). A name written with a later Unicode may hold
//     one, and section 5.3 says not to delete such a code point blindly.
//
// Half of a surrogate pair on its own is no character. It becomes U+FFFD before anything is dropped, or two halves
// with a dropped mark between them would join into a character, which can be one of those dropped.
//
// On one line every run of spaces becomes one plain space, but a narrow no-break space (U+202F) that stands alone
// stays: before Unicode 16.0 it was written between a Mongolian word and its suffix, a place the vowel separator has
// since taken (section 13.5). The other spaces that \s matches still become a plain one, though a name may hold them:
// the no-break space, the ideographic space, the Ogham space mark, which is
// generally drawn as a line, and the fixed-width spaces (section 6.2).
//
// Sources, checked 2026-12-22: PropList.txt and DerivedCoreProperties.txt of Unicode 18.0.0
// (https://www.unicode.org/Public/UCD/latest/ucd/), the Unicode 18.0.0 core specification, chapters 3, 5, 6 and 13
// (https://www.unicode.org/versions/Unicode18.0.0/core-spec/), https://www.unicode.org/reports/tr55/,
// https://www.cve.org/CVERecord?id=CVE-2021-42574 and https://cwe.mitre.org/data/definitions/150.html. Node's regular expressions carry its own Unicode version.
//
// --json output and MCP's messages on stdout do not come through here: programs read them, and they are exact.

import { problemLine } from '../src/store/openingReport.js';

/** The marks that show nothing, but for the two joiners and the Mongolian vowel separator. */
const UNSEEN = /(?![\u200c\u200d\u180e])(?=\p{Default_Ignorable_Code_Point})\p{Cf}/gu;
/** Control characters and separators, but for the line break and the tab, which lay a text out. */
const CONTROL = /(?![\n\t])[\p{Cc}\p{Zl}\p{Zp}]/gu;

/** A text of any number of lines, its line breaks and tabs kept. @param {string} text */
export const printable = (text) => text.toWellFormed().replace(/\r\n/g, '\n').replace(UNSEEN, '').replace(CONTROL, ' ');

/** A name or a sentence on one line: every run of spaces, line breaks and controls is one space, but for a lone U+202F. @param {string} text */
export const oneLine = (text) => text.toWellFormed().replace(UNSEEN, '').replace(/[\s\p{Cc}]+/gu, (run) => (run === '\u202f' ? run : ' ')).trim();

/**
 * A result as indented JSON. What JSON leaves as it is (U+007F to U+009F, the marks that show nothing) is written
 * as its \u code, so the JSON still holds the same values. JSON.stringify writes half of a surrogate pair as its
 * code already, and nothing is dropped, so no halves join.
 * @param {unknown} value
 */
export function printableJson(value) {
  const code = (/** @type {string} */ c) => c.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  return String(JSON.stringify(value, null, 2)).replace(UNSEEN, code).replace(CONTROL, code);
}

/** The most characters a problem's line has. */
const LINE_MOST = 300;

/** A line cut to a length, with an ellipsis; never between the two halves of a surrogate pair. @param {string} line @param {number} most */
const cut = (line, most) => (line.length > most ? `${line.slice(0, most - 1).replace(/[\ud800-\udbff]$/, '')}…` : line);

/**
 * The problems found on opening a font, a line each in the app's words (src/store/openingReport.js): the first
 * few, each cut to a length, then how many more.
 * @param {import('../src/store/openingReport.js').OpeningProblem[]} problems @param {number} [most]
 */
export function problemLines(problems, most = 5) {
  const lines = problems.slice(0, most).map((p) => cut(oneLine(problemLine(p)), LINE_MOST));
  const more = problems.length - lines.length;
  return more > 0 ? [...lines, `and ${more} more problem${more === 1 ? '' : 's'} found on opening`] : lines;
}
