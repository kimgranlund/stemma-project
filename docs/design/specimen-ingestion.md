# Specimen ingestion and rubric scoring

Ingesting a type specimen page: panels, isolated glyphs, distinctive traits and rubric scores with provenance.

> Exported from the live design doc: https://claude.ai/artifact/2LY4VMfNp4qX9DUQ6ouzBv

14 December 2026 · Kim Granlund. Issues #299 (reference analysis can't decompose line-fill lettering) and #295 (the line-fill treatment).

## Goal and scope

**Status.** Built so far: the `specimen` vocabulary (PR 301). The code below lands in the next pull request; until then this section and the ones after it are the plan.

Stemma ingests a type specimen (one long page or a set of images) into a **reference record**: where it came from, which panels it holds, every example glyph isolated with its measurements, the traits that make the design distinctive, and its scores on a fixed set of category rubrics. The agent then draws from the record, not from a single look at the picture.

The first reference is Fabian Widmer's *Fab Figures Typeface* on Behance: a figures-only display family of 10 styles (the page states 2 for big, 2 for normal and 2 for small sizes, and 4 patterned styles), high contrast with curly ball terminals. Behance refused a direct fetch (HTTP 403), so the record is built from Kim's 1301 × 8000 px screenshot of the page.

In scope: splitting a page into panels, naming what each panel shows, isolating each example glyph and grouping its parts (the dot of an i belongs to its stem), measuring each glyph and the set, finding distinctive traits, measuring line-fill styles as envelope plus fill (issue #299), and scoring. Out of scope for now: recognising which character a glyph is (the model labels it, and the record marks the label as judged), and drawing the line-fill treatment itself (issue #295).

## Pipeline

Ingestion runs in seven steps. Steps 1 to 5 will be pure code in `src/reference/` (layer L1, page, worker or Node, no dependency). Step 6 is the model's judgement, recorded as judged. Step 7 combines both.

1. **Intake.** One image or a set of images, each with its provenance: source URL, the date it was captured, how it was captured (screenshot, download, scan), and the designer, foundry and licence notes the page states. The bytes are stored once, by hash, in the project's `attachments/`, as chat images are.
2. **Panels.** `splitPanels` finds the rectangles of one flat colour that stand apart from their surroundings (the cards of a Behance page, the sheets of a PDF specimen). A panel shows as a pair of long straight edges: a colour run that starts at the same x in row after row, and one that ends there. Both directions are tried, so a panel whose glyphs bleed off its sides is still found by its top and bottom. A rectangle that mostly holds other rectangles is a container (a white column of cards) and gives way to them. A prototype of this on the Fab Figures screenshot found all 11 specimen panels, plus the page's own chrome below them; the code pull request carries it as an eval.
3. **Glyphs.** `panelInk` reads each panel's ink against the panel's own colour, so light-on-dark and colour panels read the same. `glyphsOf` splits the ink into connected parts, gathers them into lines by height overlap, and gathers parts into glyphs where they overlap horizontally. So the dot of an i, an accent, a broken ball terminal and the strands of a line-fill figure each stay with their glyph. Lines much shorter than the panel's tallest are captions.
4. **Panel kind.** Each panel is named from a closed set by explicit rules over its measures (glyph count, lines, size spread, cropping, repeated shapes, rules, line-fill and colour), with **unclassified** as a real answer. The kinds are character set, style comparison, setting (glyphs in use), detail (a few large or cropped glyphs) and text. Tags add line-fill, colour and cropped.
5. **Measures and traits.** Each glyph is measured: size, proportion, stroke widths and contrast, and its parts. Then traits are looked for: detached parts with their shape (round, square, diamond, oval or irregular, from how much of their box they fill and their proportions), the dot of i and j among them, ball terminals (a disc of ink attached on one side only), and line-fill (see the line-fill section, step 1). Within a set, glyphs far from the set's median (by median absolute deviation) are noted as outliers.
6. **Judgement.** The model sees each panel's crop and the measures. It labels each glyph's character, confirms or corrects the panel kind, and adds traits code cannot measure (calligraphic or ornate details, a curly ball, an unusual join). Each judged item says so and names the glyphs it rests on.
7. **Record and scores.** Everything goes into one reference record, scored against the category rubrics (below).

## Record schema

One JSON record per reference, `specimen-record/1`, stored in the project folder at `.stemma/references/<id>.json` (recommended on a decision card; awaiting Kim). Every value carries its **basis**: `measured` (code, from pixels), `judged` (the model, from the crop) or `stated` (the source says so).

| Field | Holds | Basis |
| --- | --- | --- |
| `id`, `schema` | Kebab-case id; `specimen-record/1` | — |
| `source` | URL, title, designer, foundry, publisher (Behance), date captured, how captured, licence notes, and why the page was not fetched when it was not | stated |
| `images[]` | Attachment hash, width and height in pixels | measured |
| `family` | Name, style names, style count, script and character scope (figures only, Latin) | stated or judged |
| `panels[]` | Id, image, box in pixels, background colour, kind, tags, glyph ids | measured, then judged |
| `glyphs[]` | Id, panel, line, box, parts (box, pixels, role: main or detached), character label, style label, measures | measured; labels judged |
| `traits[]` | Concept, statement, value with unit, glyph ids as evidence | measured or judged |
| `scores[]` | Rubric category, position on its scale, quality grade 0 to 4, confidence, evidence | per criterion |

The source of the first record: *Fab Figures Typeface* by Fabian Widmer, a Behance project page (its exact URL is not in the screenshot and is still to confirm), sold through Letterwerk.ch at 10 USD per style, captured 14 December 2026 as a full-page screenshot because Behance answered HTTP 403. Licence notes: a commercial typeface, and the specimen images are the designer's, so the screenshot stays out of the public repository (Kim's decision).

## Rubric categories

Each category gives two answers, as Kim chose: a **position** on its scale (what the design is) and a **quality grade** from 0 to 4 (how well it is done). Positions use PANOSE's bands where PANOSE defines one, cited from the prototype's ontology, and its Decorative digits since specimens like this one are display faces; elsewhere the scale is Stemma's and says so. A grade is measured where code can measure it, as consistency across the set, and judged otherwise.

| Category | Concept | Position (scale) | Quality grade | Basis |
| --- | --- | --- | --- | --- |
| Weight | `design-quality:weight` | PANOSE Decorative Weight (4.3), banded as Latin Text Weight (2.3) from height over stem: Very Light to Extra Black | Stem consistency across glyphs | measured |
| Contrast | `design-quality:contrast` | PANOSE Decorative Contrast (4.5), banded as Latin Text Contrast (2.5) from thin over thick: None to Very High, plus Horizontal and Broken | Contrast consistency across glyphs | measured; Broken judged |
| Proportion | `design-quality:proportion` | Width over height: condensed, normal, wide (Stemma's bands) | Height alignment across a line | measured |
| Slant | `design-quality:slant` | Degrees, upright or sloped | — | measured |
| Terminals | `specimen:terminal-shape` | Ball, teardrop, flat, wedge, flared, hook, swash, none | Judged finish | measured count, judged class |
| Detached parts | `specimen:detached-part` | Shape: round, square, diamond, oval, irregular | Judged | measured |
| Fill and lining | `specimen:fill-and-lining` | PANOSE Decorative Treatment (4.7) and Lining (4.8): solid, patterned (line-fill), outline, inline, engraved | Line regularity: spread of the line pitch | measured |
| Rhythm | `specimen:spacing-rhythm` | Gap over stem in a set line | Gap consistency | measured |
| Construction and genre | `classification:genre` | Closest class in the classification scheme | Judged | judged |
| Character set | `specimen:character-set-coverage` | Counts by category: figures, punctuation, currency, maths, symbols, letters | Completeness against the family's stated scope | counted from judged labels |
| Family | `specimen:family-structure` | Styles, their variants and what changes between them | Judged | stated and judged |

Grade anchors: **0** absent or broken, **1** inconsistent, **2** serviceable, **3** consistent, **4** exemplary. A measured grade maps the coefficient of variation: 0.05 or less is 4, up to 0.10 is 3, up to 0.20 is 2, up to 0.35 is 1, and above that is 0. Each score has a confidence: 1 when measured on 5 or more glyphs, lower with fewer, and the model's own for judged grades.

Figures-only families have no capital H, E or O, so weight and contrast read the figure height for the cap height and the 0 for the O. The record notes this substitution beside each score.

## Line-fill styles: envelope plus fill

A line-fill glyph is measured as two things: its **envelope** (the solid letterform the lines fill) and its **fill** (the lines). This will close the core of issue #299, where `reference brief` read each hairline as a stroke and described a monoline sans.

1. **Detect.** Measure the ink's stroke widths and the paper gaps between ink along rows and columns. Many short, regular gaps between thin strokes mean hatching.
2. **Envelope.** Close the ink (dilate, then erode) by just over half the widest regular gap, so the lines merge into a solid shape and the real counters stay open. The envelope's stroke width, contrast and terminals are measured as for a solid glyph.
3. **Fill.** Line weight (median stroke of the lines), gap, pitch (weight plus gap), strands across a stroke (envelope stroke over pitch), and direction: from the structure tensor of the ink in small tiles, the spread of line directions says whether the lines are parallel hatching (one angle) or follow the form (many angles).
4. **Flag.** Detection reports `line-fill` on the glyph and the panel. `brief` and `score` measure the envelope when it is set, and say so.

What this does not do yet: split a figure into regions (ball, bowl, spine, tail) with a fill rule each, or rebuild the strands. Those stay with #299 and the line-fill treatment, #295.

## First fixture and eval: Fab Figures

Kim chose a synthetic page in the repository and the real screenshot kept local.

- **Synthetic page** (`test/fixtures/specimenPage.js`, to come): a page drawn in code with the same structure as the Behance page. It has a white column with grey cards: a cropped hero, a character set with a caption and three lines (dotted glyphs with round, square and diamond dots, and glyphs with ball terminals), a style grid separated by rules, a line-fill close-up of hatched figures, and a colour panel. Tests will check the panel count and kinds, every glyph isolated with its parts, each dot's shape, ball terminals found, and the line-fill envelope's stroke width within 10% of the solid glyph it was hatched from.
- **Real page** (the screenshot, kept in project files): a local eval that runs when the file is present and is skipped in CI. It will expect 11 specimen panels: 4 details (the hero, two line-fill close-ups tagged line-fill, and the colour overprint tagged line-fill and colour), 1 style comparison, 4 character sets and 2 settings. The character sets must hold 3 glyph lines each, under a caption.
- **The record** (`evals/references/fab-figures.json`, to come): the Fab Figures record with provenance, measures, judged labels and scores, but no pixels.

## Open questions

- Where records live: the project folder (recommended) or one library for all projects. Waiting on Kim's card.
- The exact Behance URL of the Fab Figures page, for the record's source.

## Decisions

- **2026-12-14. The screenshot stays out of the public repository (Kim, on a decision card).** Tests use a synthetic page; the real page runs as a local eval.
- **2026-12-14. Each rubric category gives a position and a quality grade (Kim, on a decision card).** Positions are checkable; grades are measured as consistency where possible and marked judged otherwise.
- **2026-12-14. Panels are found by paired straight edges, not by gutters.** A gutter cut splits a card at its own blank rows and fails where a page has margins of a second colour; a prototype with paired edges found every card on the Fab Figures screenshot.
- **2026-12-14. Code measures and the model names.** Code never claims which character a glyph is; the model labels it from the crop and the record marks the label as judged.
- **2026-12-14. The vocabulary for panel kinds, traits and rubric categories goes in its own small pull request first (rule X9).** A new scheme, `specimen` (36 concepts): panel kinds, detached parts and their shapes with the dot of i and j, terminal shapes, line-fill with its envelope and line pitch, and the rubric's categories, position and quality grade. Bare words that already mean something in Stemma (panel, card, position, detail, setting, mark, close up, ball, dot, rhythm) are not labels: the concepts carry fuller names, such as `detail-panel` and `rubric-position`, and the dot of an i is a detached part, since "mark" already names a glyph category in Stemma's vocabulary (`glyphCategory:mark-category`, combining accents). The glossary cap rises from 46,000 to 50,000 characters, which leaves under 1,000 for the next scheme; slimming the glossary (scope notes out of it, say) is the next step before any further raise. (Review of PR 301.)
- **2026-12-14. Weight and contrast take PANOSE's Decorative digits.** Specimens like Fab Figures are display faces, so the positions cite Decorative Weight (4.3) and Contrast (4.5), which are banded as the Latin Text digits and add Horizontal and Broken contrast. (Review of PR 301.)

## Sources

- PANOSE Classification Metrics Guide, sections 2 (Latin Text: Weight 2.3, Contrast 2.5) and 4 (Latin Decorative: Weight 4.3, Contrast 4.5, Treatment 4.7, Lining 4.8), Hewlett-Packard, hosted by Monotype (monotype.github.io/panose/), read and cited in the prototype's ontology (`ontology/schemes/classification.json`; sources retrieved 10 December 2026).
- The Fab Figures page itself, from Kim's full-page screenshot of 14 December 2026: the description, the stated character set, the 10 styles and the Letterwerk.ch price line are read from it.
