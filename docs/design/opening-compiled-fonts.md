# Opening compiled fonts

Status: spec.
Purpose: How Stemma opens an OTF or TTF as a new project, what comes across, what is lost, and the order to build it in.

15 December 2026 · Claude, for Kim Granlund. Written from the Glyphs parity study (PR #431, gap `opening-compiled-fonts`). Kim answered its two open questions on 16 December 2026 (Decisions); a choice still marked **Proposed** is one Kim was not asked, and stays open to review.

## Summary

Glyphs opens OTF, TTF, TTC and PFB files as editable fonts. Stemma opens only sources today: `.stemma` folders, UFOs with a designspace, and `.glyphs` files. Stemma will open a static OTF or TTF as a new one-master project, then a variable TTF as a multi-master project, with an import report that names everything the binary could not give back. TTC, PFB and CFF2 come later or not at all.

A compiled font is not a source. Opening one is a rescue path (a lost source, a font to study, a font to extend under its licence), and the report must say plainly what did not survive.

## What Glyphs does

From the Glyphs 4 Handbook ([single page](https://handbook.glyphsapp.com/single-page), read 10 December 2026) and the [Glyphs 4.0 changelog](https://updates.glyphsapp.com/Glyphs4.0-4000.html), read 10 December 2026:

- Opening applies Glyphs' naming scheme and syncs composite metrics with their bases, unless turned off in the settings; a user setting keeps the file's own glyph names instead (Import & Export > Opening Font Files > Font File Importing Behaviors; Settings > User Settings).
- Several fonts can be imported as masters of one file with Add Other Font, and must be compatible to interpolate (Importing Multiple Font Files into a Glyphs File).
- The features to import are listed, with shared lookups moved into a prefix. Kerning and groups mostly survive; contextual kerning does not (Importing OpenType Features).
- Most glyph-level PostScript hints, alignment zones and standard stems survive, but hints are no longer attached to nodes (Importing PostScript Hints).
- Glyphs 4.0 imports the avar table (4.0 changelog). The prototype's Glyphs record also says Glyphs 4.1 imports CFF2 fonts; that changelog page was not re-read for this doc.

## What Stemma has

- `readSfnt` (`src/export/sfnt.js`) splits a font into its tables. It reads Stemma's own exports back: in tests, and in `src/export/compile.js`, which takes the CFF table out of the font opentype.js builds.
- `readCff` and `decodeCharString` (`src/export/cff.js`) read only what Stemma itself writes: an unhinted CFF 1 font with no subroutines. `readCff` throws on a CID-keyed font (ROS or FDArray), on a font with an Encoding, on the predefined charsets 1 and 2 (Expert, ExpertSubset) and on local Subrs; for charset 0 (ISOAdobe, also the default when the operator is absent) it returns no charset bytes; `decodeCharString` throws on every hint operator (`hstem`, `vstem`, `hstemhm`, `vstemhm`, `hintmask`, `cntrmask`) and on subroutine calls (`callsubr`, `callgsubr`). The autohinter uses them only on its own export. `readCff` returns the charset as raw bytes; nothing decodes it into names yet. So opening a font made by another tool needs a reader of its own (Build order, slice 1).
- The vendored opentype.js 2.0.1 (`src/vendor/opentype/README.md`) parses fonts, but stays approved for one job: building the CFF table of an OTF export. Kim chose Stemma's own readers over its parser at run time (Decisions, 2026-12-16).
- Nothing reads `glyf`, `loca`, `cmap`, `post`, `hmtx`, `GPOS`, `GDEF`, `fvar` or `gvar` from outside.

## Glyph names

Where names come from decides how faithful a reopened font feels ([OpenType 1.9.1, post](https://learn.microsoft.com/en-us/typography/opentype/spec/post), read 15 December 2026):

- A CFF 1 font must use a version 3.0 `post` table, which carries no names; its names are in the CFF charset, whose bytes `readCff` returns for a custom charset (format 0, 1 or 2 at an offset); the predefined charsets 0 to 2 must be read too.
- A TrueType font carries names in a version 2.0 `post` table (indices below 258 are the standard Macintosh names, the rest Pascal strings), or none in version 3.0.
- **Proposed:** keep the font's own names when it has them, as Glyphs' "Keep Glyph Names from Imported Files" does. A font with no names gets `uniXXXX` names from `cmap`, and `glyphN` for the rest. Stemma does not rename to a naming scheme on import: it has no glyph info database, and a rename is a separate, undoable step (`renameGlyphs`, PR #437).

## What comes across

| Part | Static OTF | Static TTF | Variable TTF |
|---|---|---|---|
| Outlines | CFF charstrings, cubic, kept as is | `glyf` quadratic curves, each raised to one cubic with the same shape | as TTF, per master from `gvar` |
| Components | none: CFF has no components, so composites arrive as outlines | `glyf` composites become components with their offset and transform (a scale, an x and y scale, or a 2×2 matrix); a component placed by matching points instead of an offset is drawn out and reported | as TTF |
| Metrics | advance and left side bearing from `hmtx`; vertical metrics from `hhea`, `OS/2` | the same | the same, at each master |
| Unicode values | the Unicode subtables of `cmap` | the same | the same |
| Kerning | `GPOS` pair adjustment (lookup type 2), also when wrapped in an extension lookup (type 9), as most large fonts do: format 1 as glyph kerning, format 2 as class kerning; kerning inside contextual lookups (types 7 and 8) is listed, not rebuilt | the same, and the older `kern` table (format 0 pairs) when the font has no `GPOS` kerning | per master, from the default and its deltas, which sit in `GDEF`'s item variation store |
| Mark anchors | `GPOS` mark-to-base (type 4) and mark-to-mark (type 6) anchors become glyph anchors, named by mark class | the same | the same |
| Features | other lookups are listed in the report, not reconstructed | the same | the same |
| Hints | dropped and reported | dropped and reported | dropped and reported |
| Masters | one | one | the default instance, plus one master per distinct peak position in `gvar`'s regions (often an axis extreme, but a peak can sit anywhere, so intermediate peaks become intermediate masters); `avar` becomes the designspace map |

**Proposed:** features other than kerning and marks are not rebuilt into `.fea` in the first slices. Decompiling GSUB back to readable feature code is a project of its own (Glyphs moves shared lookups into a prefix and still loses contextual kerning); the report lists each lookup by feature and type so the designer can rewrite what matters.

The table rests on OpenType 1.9.1, read 15 December 2026: [glyf](https://learn.microsoft.com/en-us/typography/opentype/spec/glyf) (composite placement by offset or by matching points, and the three transform forms), [GPOS](https://learn.microsoft.com/en-us/typography/opentype/spec/gpos) (pair adjustment formats 1 and 2, mark attachment types 4 and 6, contextual types 7 and 8, extension type 9) and the [font variations overview](https://learn.microsoft.com/en-us/typography/opentype/spec/otvaroverview) (the default instance lives in the ordinary tables; each delta applies over a region with a peak, usually but not always at an outer position; `avar` remaps normalised coordinates). How `cmap` subtables are chosen, and the `kern` table's formats, were not checked for this doc.

## The import report

Every open of a compiled font ends with a report in the Problems tab and the status line:

- the outline flavour and table list;
- how names were chosen (kept, from `cmap`, or `glyphN`);
- components drawn out, with the reason;
- hints dropped;
- feature lookups not rebuilt, by feature and lookup type;
- anything refused (a table that failed to parse, a glyph whose outline could not be read).

A glyph opens empty, and is named with the reason, when its charstring cannot be read: an operator Stemma does not read (the arithmetic and storage operators of #5177 among them, as no font tool Stemma knows writes them), too few numbers for an operator, more than 48 numbers on the stack, a call nested more than ten deep, an accented glyph built with `endchar` (seac), or more than 20,000 operations. A whole font is refused when its glyphs together run more than 1,000 operations a glyph (at least a million, at most 20 million), when its `cmap` covers more code points than there are, when a table is shorter than its counts say, when a CFF DICT holds a real number that does not end before the DICT does, when its outlines draw more points than its size allows (two a byte of the file, at least 250,000, at most 2 million), or when its table directory or a table runs past the end of the file; code points that map to glyphs the font does not have are left out and counted in the report, and a glyph name longer than OpenType's 63 characters is shortened to 63, with a report line.

## Where it lives

- Reading the binary tables belongs beside `readSfnt` and `readCff` in `src/export/`, the folder that already knows the tables (rule A7: font binaries in `src/export/`). Building a project from them belongs in `src/store/`, beside the `.glyphs` reader, and goes through the same opening path as the File menu's other opens.
- The File menu gains "Open a font file (.otf, .ttf)…" beside "Import Glyphs file…". Like the other opens, it needs the browser's file picker, so it is a step only the person takes (`docs/design/agent-tool-api.md`, "What only the person does").

## Build order

1. Static OTF: `cmap`, `hmtx`, `hhea`, `OS/2`, `post`, `name`, the CFF charset decoded into names, and the charstrings into paths. The charstrings need a Type 2 interpreter of their own, since `decodeCharString` refuses what other tools write: it must count stems to know each `hintmask` and `cntrmask` length, run local and global subroutines (with their bias), read past the hints, and handle the flex operators and the advance width. The CFF reader must also take the charsets 0 to 2 and read a CID-keyed font through its FDArray and FDSelect, or refuse it in the report. PR #450 builds such an interpreter. One master, no components. Gate: a parser, no op.
2. Static TTF: `glyf` and `loca`, quadratic to cubic, composites as components.
3. Kerning and mark anchors from `GPOS` and `GDEF`.
4. Variable TTF: `fvar`, `gvar`, `avar`, the default instance plus one master per distinct peak in `gvar` (as the table above says). Kerning and anchor deltas come from `GDEF`'s item variation store, which `GPOS` device tables point into; this slice reads it, or lists the varied kerning in the report until it does.
5. Later or never: TTC (a collection: pick one font), PFB (Type 1, a format of its own), CFF2.

Each slice carries a round-trip test: export a fixture font, open the export, and compare outlines, metrics, Unicode values and kerning within a stated tolerance. Outlines are compared with the export's outline stage (the paths after its own overlap removal, rounding to integers and direction fixes), not with the source drawing, which the export has already changed: zero tolerance for OTF against that stage; for TTF, the error the export's own `cu2qu` step allows.

## Answered questions

Kim accepted both proposed answers on a decision card on 16 December 2026 (Decisions):

1. Stemma reads every table with its own readers, as it writes every table but CFF, so one set of table code is tested both ways; the vendored opentype.js parser is not used at run time.
2. A compiled font opens as a new project only, at first. Adding one as a master of the open project (Glyphs' Add Other Font) may come after slice 4.

## Decisions

- **2026-12-16. Fifth round: glyph file names take a counter per base name, and the whole open path is measured.** From review of PR #450 (16,000 glyph names of `*` and `?`, which all make the file name `________________.glif`, took 35.6 s to turn into files, as `glyphFileName` in `src/store/glif.js` counted from 1 again for every clash). The clash counter now resumes per base name and suffix for each set of taken names; as a set only grows, every number below the counter is still taken, so the names are the same ones UFO 3's user name to file name convention gives when it scans from 1, and existing projects keep their files. The same 16,000 names now make their files in 0.16 s. A pass over the rest of the open path (`readOpenTypeFont`, `readFontFile`, the store import, the first save and opening the project again) looked for other work that scans all glyphs or restarts a counter for each, and found none: profiles are led by XML parsing and garbage collection. Measured (Node 22, one process each, 16 December 2026): 64,000 named glyphs read in 0.12 s, open in 7.5 s, save in 1.9 s and reopen in 3.0 s (0.9 GB), a quarter of them in a quarter of the time; 1.1 million code points over 65,535 glyphs open in 13.5 s (1.5 GB); one glyph with 400,000 code points in 1.6 s; 2 million points open in 22 s and reopen in 11 s (2.8 GB). Tests now pin the point budget's numbers, the three points each curve spends, and that the `name` table decodes only the ids it uses.
- **2026-12-16. Fourth round: a read is bounded by budgets, and what the worst case costs is measured.** From review of PR #450 (65,535 glyphs named by one 20,000-byte string did not return in 60 s; 65,535 `name` records over one 64 KB string took 22 s; 65,535 directory records over the whole file ran out of memory). Each round had found one more path, so the class is closed by budgets instead of by instances. What bounds a read (`READ_LIMITS` and `CHARSTRING_LIMITS` in `src/export/readFont.js`): every table and every CFF INDEX item is a view into the file, never a copy, and a directory record or INDEX past the end is refused; each CFF string id is decoded once and only up to 63 bytes, the most a glyph name may hold ("Names must be no longer than 63 characters", [OpenType 1.9.1, post](https://learn.microsoft.com/en-us/typography/opentype/spec/post), version 2.0, read 16 December 2026), and a longer name is shortened to 63 and counted in one report line; the `name` table decodes only ids 1, 2, 16 and 17, and only a record whose rank beats the one held, so at most three a name; charstrings run at most 20 million operations; outlines draw at most two points for each byte of the file, at least 250,000 and at most 2 million (Stemma's own: Inter Bold draws 0.14 a byte), and a font past that is refused; the cmap maps at most the 1,114,112 code points Unicode has. Measured on crafted fonts (Node 22, one process each, 16 December 2026): the slowest read was 0.7 s (20,000 glyphs drawing just past 2 million points, refused) and the largest 320 MB (1.9 million points, opened); 65,535 glyphs each failing, sharing one name, or mapped by 1.1 million code points read in at most 0.6 s and 210 MB; the round-4 fonts now read in 15 to 160 ms. Opening the result as a project costs more than reading it: saving a new project had looked through every written file for each glyph file, quadratic (9.7 s at 8,000 glyphs, minutes at 65,535), and is now linear, and the import report appends its problems in a loop rather than a spread, which 131,070 problem lines (65,535 glyphs that each fail) overflowed; 65,535 glyphs then open in 8 to 13 s and 0.8 to 1.4 GB, and 1.9 million points in 27 s and 2.6 GB, which is why the point ceiling is 2 million and not higher. The ceiling may refuse a real font: the opentype.js comparison (2026-12-15) read three Apple fonts with 6.35 million points between them.
- **2026-12-16. A hostile or damaged font fails fast and in words.** From review of PR #450 (a fan-out of subroutines ran for seconds, a cmap group of every 32-bit value for 7.6 s, a large INDEX ran out of memory). The interpreter keeps #5177's limits (48 numbers, ten nested calls, as Technical Note #5177 Appendix B allows) and Stemma's own operator budgets: 20,000 a glyph and 1,000 a glyph for the font, at least a million and at most 20 million (Inter Bold runs at most 342 in a glyph and 284,307 in all; 20 million take under a second). Stack underflow throws, so the glyph opens empty and is named instead of drawing NaN. `cmap` format 12 is clamped to U+10FFFF and both formats to the font's glyph ids; ranges that cover more code points than Unicode has (or the BMP, for format 4) are refused. `readIndex` returns views and refuses offsets that do not start at 1, go down, or leave the table. A glyph named `__proto__` opens as `__proto__.1`, as the font model keys glyphs by name in plain objects, and the report says so. Each operator is tested point for point against fontTools 4.69.1 (`test/openFont.test.js`). Second round, the same day: a DICT real number with no end nibble refuses the font instead of looping forever; glyphs that share a name take their `.N` suffixes from a counter per name, so 20,000 of them open in milliseconds, not 21 seconds; and CFF and `name` strings are decoded in chunks, so a very long one is read rather than reported as a cut-short file. Third round, the same day: a CFF charset (format 0, 1 or 2) that ends before it names every glyph is refused, in the reader, where a format 1 one had looped forever, and in the autohinter's `readCff`, whose `charsetLength` had returned a wrong length without a word; the hostile-input tests run the reader in a worker thread with a deadline, since a loop that never yields cannot be stopped by a test timeout, so a regression fails in seconds instead of hanging CI.
- **2026-12-16. Kim's answers: Stemma's own table readers, and a new project only at first.** Kim chose "Accept all five" on the decision card for this doc and `color-fonts.md`, on 16 December 2026. Compiled fonts are read with Stemma's own table code in `src/export/`, not opentype.js at run time; a compiled font opens as a new project only, and adding one as a master is left until after slice 4. Correction the same day, from review: `readCff` and `decodeCharString` read only Stemma's own unhinted exports, so slice 1 needs a charstring interpreter (Build order). Still proposed, as Kim was not asked: keeping the font's own glyph names, and features other than kerning and marks are listed, not rebuilt.
- **2026-12-15. Slice 1 is built: static CFF .otf fonts open as one-master projects.** `src/export/readFont.js` reads the tables with Stemma's own code (Kim's answer to question 1, 16 December 2026), including a Type 2 charstring interpreter with global and local subroutines, hint masks and the four flex operators; `src/store/fontFile.js` turns the result into one UFO, which opens like any UFO folder. It is in the File menu ("Open a font file (.otf)…") and the binary (`--from Font.otf`). The CFF standard strings come from the vendored opentype.js 2.0.1 by a generator (`scripts/build-cff-strings.mjs`). Checked against opentype.js's own parser on three installed third-party fonts: 72,338 glyphs and about 6.35 million points, with no difference in any point or advance width. A charstring that uses endchar to build an accented glyph (seac) opens empty and is named in the report.
- **2026-12-15. Compiled fonts open as new projects, keeping their own glyph names, with an import report of what was lost (proposed; the two questions answered 2026-12-16, above).** Sources: the Glyphs 4 Handbook, read 10 December 2026, and OpenType 1.9.1 `post`, read 15 December 2026, as cited above. Static OTF comes first, as its outlines are cubic like Stemma's (the reason first given here, that `readCff` already reads its outlines, was wrong; see 2026-12-16); features other than kerning and marks are listed, not rebuilt.
