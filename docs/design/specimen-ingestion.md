# Specimen ingestion and rubric scoring

Ingesting a type specimen page: panels, isolated glyphs, distinctive traits and rubric scores with provenance.

> Exported from the live design doc: https://claude.ai/artifact/2LY4VMfNp4qX9DUQ6ouzBv

14 December 2026 · Kim Granlund. Issues #299 (reference analysis can't decompose line-fill lettering) and #295 (the line-fill treatment).

## Goal and scope

**Status.** Built: the `specimen` vocabulary (PR 301) and steps 2 to 5 and 7 of the pipeline, and step 6 through the agent: `ingestSpecimen` in `src/reference/index.js` turns a decoded page into a `specimen-record/1` with every measured value filled in (`node scripts/ingest-specimen.mjs page.png record.json`), and the agent reads a page sent in the chat with `reference specimen`, then records its judgement with `reference label`, following the built-in `read-specimen` skill. The page itself is a chat attachment, saved in `attachments/` by hash as every chat image is; the record names that hash.

Stemma ingests a type specimen (one long page or a set of images) into a **reference record**: where it came from, which panels it holds, every example glyph isolated with its measurements, the traits that make the design distinctive, and its scores on a fixed set of category rubrics. The agent then draws from the record, not from a single look at the picture.

The first reference is Fabian Widmer's *Fab Figures Typeface* on Behance: a figures-only display family of 10 styles (the page states 2 for big, 2 for normal and 2 for small sizes, and 4 patterned styles), high contrast with curly ball terminals. Behance refused a direct fetch (HTTP 403), so the record is built from Kim's 1301 × 8000 px screenshot of the page.

In scope: splitting a page into panels, naming what each panel shows, isolating each example glyph and grouping its parts (the dot of an i belongs to its stem), measuring each glyph and the set, finding distinctive traits, measuring line-fill styles as envelope plus fill (issue #299), and scoring. Out of scope for now: recognising which character a glyph is (the model labels it, and the record marks the label as judged), and drawing the line-fill treatment itself (issue #295).

## Pipeline

Ingestion runs in seven steps. Steps 1 to 5 are pure code in `src/reference/` (layer L1, page, worker or Node, no dependency): `specimen.js` (panels and glyphs), `linefill.js`, `traits.js`, `kinds.js`, `rubric.js` and `record.js`. Step 6 is the model's judgement, recorded as judged. Step 7 combines both.

1. **Intake.** One image or a set of images, each with its provenance: source URL, the date it was captured, how it was captured (screenshot, download, scan), and the designer, foundry and licence notes the page states. The bytes are stored once, by hash, in the project's `attachments/`, as chat images are.
2. **Panels.** `splitPanels` finds the rectangles of one flat colour that stand apart from their surroundings (the cards of a Behance page, the sheets of a PDF specimen). A panel shows as a pair of long straight edges: a colour run that starts at the same x in row after row, and one that ends there. Both directions are tried, so a panel whose glyphs bleed off its sides is still found by its top and bottom. A rectangle that mostly holds other rectangles is a container (a white column of cards) and gives way to them. On the Fab Figures screenshot it finds all 11 specimen panels, plus the page's own chrome. Bands of a panel's own colour split only by thin lines are a panel ruled across (a setting, a style grid), not cards, so the panel stays whole.
3. **Glyphs.** `panelInk` reads each panel's ink against the panel's own colour, so light-on-dark and colour panels read the same. `glyphsOf` splits the ink into connected parts, gathers them into lines by height overlap, and gathers parts into glyphs where they overlap horizontally. So the dot of an i, an accent, a broken ball terminal and the strands of a line-fill figure each stay with their glyph. A small part above a line joins it within half the line's height, but one below only when it nearly touches, because what sits a little under a specimen glyph is its caption. Lines much shorter than the panel's tallest are captions. Thin straight lines are rules, unless three or more lie parallel a few thicknesses apart: then they are a hatched glyph's strands, joined by closing the gaps between them only.
4. **Panel kind.** Each panel is named from a closed set by explicit rules over its measures (glyph count, lines, glyph height, cropping, repeated shapes, rules and line-fill), with **unclassified** as a real answer. The kinds are character set, style comparison, setting (glyphs in use), detail (a few large or cropped glyphs) and text. Tags add line-fill and cropped; a colour tag is not built yet (`panelInk` measures the ink's hues, which nothing reads so far).
5. **Measures and traits.** Each glyph is measured: size, proportion, stroke widths and contrast, and its parts. Then traits are looked for: detached parts with their shape (round, square, diamond, oval or irregular, from how much of their box they fill and their proportions), the dot of i and j among them, ball terminals (a disc of ink attached on one side only), and line-fill (see the line-fill section, step 1). Within a character set, glyphs whose contrast is far from the set's median (by median absolute deviation) are noted as outliers, over the glyphs that have a hairline, and not when the hairlines are 3 pixels or less.
6. **Judgement.** The model sees each panel's crop and the measures. It labels each glyph's character, confirms or corrects the panel kind, and adds traits code cannot measure (calligraphic or ornate details, a curly ball, an unusual join). Each judged item says so and names the glyphs it rests on. In the agent: `reference specimen` returns the panels, traits and measured scores, the categories still to judge, and a grey crop of each character-set, style and detail panel (at most six, 768 px wide) with its glyph ids by line, left to right. `reference label` takes `labels` (glyph id to character), `kinds` (corrections, keeping the measured kind beside), `judged` scores and `traits`. Everything it sets is marked judged: a glyph's `judged` fields, a panel's basis, and a score's `judged` list (position, grade, note). It refuses a new position or grade for a measured category (a note is fine, and so is a grade where the measures withheld one), a judged score with no `set` when the record has several, a set or panel the record lacks, a kind outside the panel kinds, a label that is not a short string, a trait whose concept is not in the vocabulary, and any record `checkRecord` would refuse; a refused call changes nothing. A second `reference specimen` on an id already in use is refused unless it passes `replace: true`, so labels are never dropped silently. Crops show character sets first; panels past the sixth are listed as `notShown`.
7. **Record and scores.** Everything goes into one reference record, scored against the category rubrics (below).

## Record schema

One JSON record per reference, `specimen-record/1`, stored in the project folder at `references/<id>.json` (recommended on a decision card; awaiting Kim). Every value carries its **basis**: `measured` (code, from pixels), `judged` (the model, from the crop) or `stated` (the source says so).

| Field | Holds | Basis |
| --- | --- | --- |
| `id`, `schema` | Kebab-case id; `specimen-record/1` | — |
| `source` | URL, title, designer, foundry, publisher (Behance), date captured, how captured, licence notes, and why the page was not fetched when it was not | stated |
| `images[]` | Attachment hash, width and height in pixels | measured |
| `family` | Name, style names, style count, script and character scope (figures only, Latin) | stated or judged |
| `panels[]` | Id, image, box in pixels, background colour, kind, tags, glyph ids; `measuredKind` when the model corrected the kind | measured, then judged |
| `glyphs[]` | Id, panel, line, box, parts (box, pixels, role: main or detached), character label, style label, measures | measured; labels judged |
| `traits[]` | Concept, statement, value with unit, glyph ids as evidence | measured or judged |
| `scores[]` | Rubric category, position on its scale, quality grade 0 to 4, confidence, evidence | per criterion |

The source of the first record: *Fab Figures Typeface* by Fabian Widmer, a Behance project page (https://www.behance.net/gallery/44142975/Fab-Figures-Typeface, given by Kim on 14 December 2026; Behance answers fetches with HTTP 403, so the URL is recorded unverified by fetch), sold through Letterwerk.ch at 10 USD per style, captured 14 December 2026 as a full-page screenshot because Behance answered HTTP 403. Licence notes: a commercial typeface, and the specimen images are the designer's, so the screenshot stays out of the public repository (Kim's decision).

## Rubric categories

Each category gives two answers, as Kim chose: a **position** on its scale (what the design is) and a **quality grade** from 0 to 4 (how well it is done). Positions use PANOSE's bands where PANOSE defines one, cited from the prototype's ontology, and its Decorative digits since specimens like this one are display faces; elsewhere the scale is Stemma's and says so. A grade is measured where code can measure it, as consistency across the set, and judged otherwise.

| Category | Concept | Position (scale) | Quality grade | Basis |
| --- | --- | --- | --- | --- |
| Weight | `design-quality:weight` | PANOSE Decorative Weight (4.3), banded as Latin Text Weight (2.3) from height over stem: Very Light to Extra Black | Stem consistency across the glyphs with a stem; capped at 2 when more than a third show none | measured |
| Contrast | `design-quality:contrast` | PANOSE Decorative Contrast (4.5), banded as Latin Text Contrast (2.5) from thin over thick: None to Very High, plus Horizontal and Broken | Consistency of thin over thick across the glyphs with a hairline; withheld when the hairlines are 3 px or less | measured; Broken judged |
| Proportion | `design-quality:proportion` | Width over height: condensed, normal, wide (Stemma's bands) | Height alignment along each line that is mostly main-height glyphs (not a line of symbols), the worst line, over glyphs within 30% of the main height | measured |
| Slant | `design-quality:slant` | Degrees, upright or sloped | — | not measured from crops yet; judged |
| Terminals | `specimen:terminal-shape` | Ball, teardrop, flat, wedge, flared, hook, swash, none | Judged finish | measured count, judged class |
| Detached parts | `specimen:detached-part` | Shape: round, square, diamond, oval, irregular | Judged | measured |
| Fill and lining | `specimen:fill-and-lining` | PANOSE Decorative Treatment (4.7) and Lining (4.8): solid, patterned (line-fill), outline, inline, engraved | Line regularity: spread of the line pitch | measured |
| Rhythm | `specimen:spacing-rhythm` | Gap over stem in a set line | Gap consistency in a set line; none on a character-set grid | measured |
| Construction and genre | `classification:genre` | Closest class in the classification scheme | Judged | judged |
| Character set | `specimen:character-set-coverage` | Counts by category: figures, punctuation, currency, maths, symbols, letters | Completeness against the family's stated scope | counted from judged labels |
| Family | `specimen:family-structure` | Styles, their variants and what changes between them | Judged | stated and judged |

Grade anchors: **0** absent or broken, **1** inconsistent, **2** serviceable, **3** consistent, **4** exemplary. A measured grade maps a robust coefficient of variation (the interquartile range over 1.349, over the median): 0.05 or less is 4, up to 0.10 is 3, up to 0.20 is 2, up to 0.35 is 1, and above that is 0. A value more than three robust deviations out, or 15% out of a set that otherwise agrees, caps the grade at 2 and is named in the score's note. Fewer than 5 values get no grade. At screenshot scale a glyph is a few dozen pixels tall, so these grades are coarse: they flag where to look, and the model or Kim judges from the crops. Each score has a confidence: 1 when measured on 5 or more glyphs, lower with fewer, and the model's own for judged grades.

Figures-only families have no capital H, E or O, so weight, contrast and proportion read the glyphs at the set's main height (the figure height stands for the cap height), and contrast is read over every glyph with a hairline rather than on O alone. The record notes this beside each score.

## Line-fill styles: envelope plus fill

A line-fill glyph is measured as two things: its **envelope** (the solid letterform the lines fill) and its **fill** (the lines). This will close the core of issue #299, where `reference brief` read each hairline as a stroke and described a monoline sans.

1. **Detect.** Measure the ink's stroke widths and the paper gaps between ink along rows and columns. Many short, regular gaps between thin strokes mean hatching.
2. **Envelope.** Close the ink (dilate, then erode) by just over half the widest regular gap, so the lines merge into a solid shape and the real counters stay open. The envelope's stroke width, contrast and terminals are measured as for a solid glyph.
3. **Fill.** Line weight (median stroke of the lines), gap, pitch (weight plus gap), strands across a stroke (the ink runs met per run across the envelope, along rows and columns), and direction: from the structure tensor of the ink in small tiles, the spread of line directions says whether the lines are parallel hatching (one angle) or follow the form (many angles).
4. **Flag.** Detection reports `line-fill` on the glyph and the panel, and the glyph's strokes, contrast and traits are measured on the envelope. `reference brief`, `trace`, `compare` and `score` use it too (docs/design/reference-images.md, 14 December 2026).

What this does not do yet: split a figure into regions (ball, bowl, spine, tail) with a fill rule each, or rebuild the strands. Those stay with #299 and the line-fill treatment, #295.

## First fixture and eval: Fab Figures

Kim chose a synthetic page in the repository and the real screenshot kept local.

- **Synthetic page** (`test/fixtures/specimenPage.js`): a page drawn in code with the Behance page's structure, five flat-colour cards on a grey page: a hero cropped by the edge, a character set of three lines with a caption under each glyph (0s with contrast, i-like glyphs with round, square and diamond dots, and glyphs with ball terminals), a style grid of one 0 in four weights and hatched, between rules, two hatched figures, and a setting between rules. `test/specimen.test.js` checks the panels and their kinds, each glyph isolated with its dot and apart from its caption, each dot's shape, the ball terminals, the line-fill pitch and weight, the rubric scores, and `checkRecord`. A colour panel is not drawn yet.
- **Real page** (the screenshot): a local test that runs when a copy sits at `evals/references/local/fab-figures.png` (git-ignored) or `STEMMA_FAB_FIGURES` names one, and is skipped otherwise, as in CI. It compares the page's panel kinds and scores with the kept record. Today it finds the 11 specimen panels as 4 details, 1 style comparison, 4 character sets and 2 settings.
- **The record** (`evals/references/fab-figures.json`): the Fab Figures record with its provenance, panels, glyph boxes, traits and measured scores, and no pixels. The judged fields are empty until the agent fills them.

## Open questions

- Where records live: the project folder (recommended, and built: `references/<id>.json`) or one library for all projects. Waiting on Kim's card; a shared library would read the same files from one place.

## Decisions

- **2026-12-14. The screenshot stays out of the public repository (Kim, on a decision card).** Tests use a synthetic page; the real page runs as a local eval.
- **2026-12-14. Each rubric category gives a position and a quality grade (Kim, on a decision card).** Positions are checkable; grades are measured as consistency where possible and marked judged otherwise.
- **2026-12-14. Panels are found by paired straight edges, not by gutters.** A gutter cut splits a card at its own blank rows and fails where a page has margins of a second colour; a prototype with paired edges found every card on the Fab Figures screenshot.
- **2026-12-14. Code measures and the model names.** Code never claims which character a glyph is; the model labels it from the crop and the record marks the label as judged.
- **2026-12-14. The vocabulary for panel kinds, traits and rubric categories goes in its own small pull request first (rule X9).** A new scheme, `specimen` (36 concepts): panel kinds, detached parts and their shapes with the dot of i and j, terminal shapes, line-fill with its envelope and line pitch, and the rubric's categories, position and quality grade. Bare words that already mean something in Stemma (panel, card, position, detail, setting, mark, close up, ball, dot, rhythm) are not labels: the concepts carry fuller names, such as `detail-panel` and `rubric-position`, and the dot of an i is a detached part, since "mark" already names a glyph category in Stemma's vocabulary (`glyphCategory:mark-category`, combining accents). The glossary cap rises from 46,000 to 50,000 characters, which leaves under 1,000 for the next scheme; slimming the glossary (scope notes out of it, say) is the next step before any further raise. (Review of PR 301.)
- **2026-12-14. Weight and contrast take PANOSE's Decorative digits.** Specimens like Fab Figures are display faces, so the positions cite Decorative Weight (4.3) and Contrast (4.5), which are banded as the Latin Text digits and add Horizontal and Broken contrast. (Review of PR 301.)

- **2026-12-14. A measured grade uses a robust spread.** The interquartile range over 1.349 stands for the standard deviation and the median for the mean, so one glyph that is meant to differ (a 1 among figures) does not sink a set's grade. The bands stay as above.
- **2026-12-14. A lapse caps a grade (review of PR 305).** A robust spread alone hid one or two glyphs far off, which is what a consistency grade is for; such glyphs now cap the grade at 2 and are named. Contrast is thin over thick everywhere in the record, and specimen strokes are measured down to one pixel.
- **2026-12-14. The agent reads specimens through the reference tool (Kim, on a decision card: "Wire it into the agent").** Two actions, `specimen` and `label`, on the existing `reference` tool rather than a new tool, so the tool list grows by a few properties (the tool-text budget rises from 38,400 to 39,200 characters). Records are kept in the project folder as `references/<id>.json`, the recommended answer to the open card, written by a save when one changed and read on open. The model never overwrites a measured position.
- **2026-12-14. Unsaved records make the project unsaved, and open checks every record (review of PR 310).** The store reads the records and tells the session through `loadReferences` and `referencesSaved` (P1); a change counts in the file service's `dirty()`, and it counts as saved only once the store has written it. On open the session loads a file only if `checkRecord` passes and its id is its file name, and a save writes only kebab-case ids, so no record names a path outside `references/`. A record file of the wrong shape is refused, never thrown on, so one bad file cannot break an open. Each change emits a `references` session event, so the save indicator sees it; the model may change a grade or position it gave itself on a measured score, never a measured one. Shrunk screenshots are not yet tested: the chat sends images at most 1,568 px on the long edge (`src/agent/images.js`), and a long page arrives smaller than the sizes this doc's figures are for.
- **2026-12-14. Alignment reads the lines of main-height glyphs; contrast outliers follow the contrast grade (second review of PR 305).** A line of symbols, whose brackets and dashes differ in height by design, no longer lowers the alignment grade. Contrast outliers are read only over glyphs with a hairline and not at the resolution floor, with the same rule as the contrast grade (`hairlinesOf`).
- **2026-12-14. Weight reads each glyph's thick stroke; contrast reads the glyphs that have a thin stroke.** The stem is the 90th percentile stroke width, as PANOSE reads E's stem, over the glyphs at the set's main height that show one. Contrast is thin over thick over the glyphs that have a hairline, and its grade is how alike those ratios are: a 1 with no hairline is the design, not a lapse. When the hairlines are 3 pixels or less, one pixel moves the ratio by a band, so the grade is withheld and the confidence falls.
- **2026-12-14. Spacing rhythm is not graded on a character set.** A character set is laid out on a grid, so its gaps follow the glyphs' widths; the position is reported and the grade waits for a set line.
- **2026-12-14. Character sets are scored one panel at a time.** Each character-set panel usually shows one style, so consistency is read within it, and the record's scores carry the panel as their set.

## Sources

- PANOSE Classification Metrics Guide, sections 2 (Latin Text: Weight 2.3, Contrast 2.5) and 4 (Latin Decorative: Weight 4.3, Contrast 4.5, Treatment 4.7, Lining 4.8), Hewlett-Packard, hosted by Monotype (monotype.github.io/panose/), read and cited in the prototype's ontology (`ontology/schemes/classification.json`; sources retrieved 10 December 2026).
- The Fab Figures page itself, from Kim's full-page screenshot of 14 December 2026: the description, the stated character set, the 10 styles and the Letterwerk.ch price line are read from it.
