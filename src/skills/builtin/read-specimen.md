---
name: read-specimen
description: Read a type specimen page (a Behance or foundry page, a long screenshot) into a reference record - panels, every example glyph, traits and rubric scores - then label the glyphs and judge what code cannot measure.
tags: [specimen:reference-record, specimen:specimen-panel, specimen:trait, specimen:rubric-category, specimen:line-fill, specimen:detached-part, specimen:terminal-shape]
triggers: ["specimen", "type specimen", "behance", "foundry page", "score this typeface", "what makes this typeface", "analyse this font page", "read this page"]
tools: [reference, ask, words]
---
# Read a specimen page

Code measures and you name. `reference specimen` measures; `reference label` records your judgement, marked
judged. Never overwrite a measured position with a guess; add a note instead.

## 1. Ingest

Call `reference specimen` with the page image and an id (kebab-case, after the family: `fab-figures`). Give
`source` from what the person said or the page shows: url, title, designer, foundry, licence. If the person gave
no address or licence, ask once with `ask`; do not invent one. A page that refused a fetch is still read from the
image: say so in `source.note`. Reading the same id again is refused, so labels are not lost; pass `replace: true`
only when the person asks to start over.

## 2. Look

The result lists the panels with their measured kinds, the traits, the measured scores, the categories still to
judge, and crops of the character-set, style and detail panels with each panel's glyph ids by line, left to right.
Look at every crop before you label.

## 3. Label

One `reference label` call:
- `labels`: each glyph id to the character it shows, in the crop's line order. Skip a glyph you cannot read.
- `kinds`: only panels whose measured kind is wrong.
- `judged`: name the `set` (the panel the score is for; the result lists them) for each. The open categories (genre, terminal shape, family structure, slant) with a position, a 0 to 4 grade
  (0 absent or broken, 1 inconsistent, 2 serviceable, 3 consistent, 4 exemplary), a confidence and the glyphs as
  evidence; a note for a measured category, or a grade where the measures withheld one.
- `traits`: what makes the design unique that code cannot measure: a curly ball, a calligraphic stroke, an
  unusual join, the shape of the dots. Give each a vocabulary concept (`specimen:i-dot`, `specimen:ball-terminal`;
  `specimen:trait` when none fits) and a statement in words, and name the glyphs it rests on.

## 4. Report

Tell the person in a few lines what the record says: the panels, the distinctive traits, the scores worth
knowing, and what you could not judge. The record is written to `references/<id>.json` when the project is saved.
