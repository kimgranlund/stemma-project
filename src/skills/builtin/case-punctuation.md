---
name: case-punctuation
description: Make case-sensitive punctuation (.case) - brackets, hyphens, dashes, guillemets raised to centre on the capitals - and turn on the case feature written from those names.
tags: [glyph-category:punctuation-category, case:upper-case, model:open-type-feature]
triggers: ["case sensitive", "case-sensitive forms", "brackets for caps", "raise the hyphen", "all caps punctuation", "case feature"]
tools: [context, metrics, kerning, edit, check]
ops: [createGlyph, addComponent, setWidth, setFeaturesFromNames]
---
# Case-sensitive punctuation

Punctuation is drawn to sit with lower case. In all-caps text, brackets, hyphens, dashes and guillemets look low, so
fonts carry raised copies named `.case` that the `case` feature switches in.

## Steps

1. Call `context`. List which of these the font has: parenleft parenright bracketleft bracketright braceleft
   braceright hyphen endash emdash guillemetleft guillemetright guilsinglleft guilsinglright at. Say which are missing
   and leave them out.
2. Read their bounds per master with `metrics`. The shift for each glyph in each master is capHeight / 2 minus the
   middle of its ink, (yMin + yMax) / 2, rounded. Cap heights are per master, so the shift is too.
3. One `edit`: for each glyph `createGlyph {glyph: "hyphen.case"}`, then `addComponent {base: "hyphen", y:
   {<master>: shift, ...}, useWidth: true}`. Fourteen glyphs or fewer is a direct edit.
4. Glyphs that need more than a shift (the at sign, guillemets in some designs) are listed for drawing.
5. `setFeaturesFromNames {tags: ["case"], add: true}`.
   The raised copies have no kerning of their own. Ask `kerning` about each default: where it is
   kerned, say so and with how many pairs, since it does not list them.
6. `check` the new glyphs. Report each shift per master and what needs drawing.

## Rules

- A component follows its base: a redrawn hyphen updates hyphen.case.
- Never move the default punctuation.
