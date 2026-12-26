---
name: figure-sets
description: Add tabular figures (.tf) and, if asked, oldstyle figures (.osf), and turn on the tnum, pnum, onum and lnum features the export writes from those names.
tags: [glyph-category:decimal-digit-sub, model:open-type-feature, property:advance-width]
triggers: ["tabular figures", "oldstyle numbers", "tnum", "figures for tables", "lining figures", "old-style figures"]
tools: [context, metrics, kerning, edit, check]
ops: [createGlyph, addComponent, setWidth, setFeaturesFromNames]
---
# Figure sets

Typesetters expect two choices: tabular figures (every figure one width, so columns line up) or proportional ones,
and lining figures (cap height) or oldstyle ones (x-height, with 3 4 5 7 9 descending and 6 8 ascending). Stemma
names the variants by suffix, as Glyphs does: `.tf` tabular lining, `.osf` oldstyle, `.tosf` tabular oldstyle, `.lf`
proportional lining. Other sets go by suffix too: `.numr` and `.dnom` (fractions), `.sups` (superiors) and `.sc`
(small caps, the features smcp and c2sc). At export, `setFeaturesFromNames` writes tnum, pnum, onum and lnum from those names.

## Steps

1. Call `context`, then `metrics` for zero to nine (`glyphs: ["zero", ..., "nine"]`) in every master. Say whether the
   defaults are tabular already (one width) or proportional.
2. Tabular: the width W is the widest figure's advance in each master, or one the designer gives. For each figure,
   one `edit` with `createGlyph {glyph: "one.tf"}`, `addComponent {base: "one", x: {<master>: (W - w) / 2, ...}}`
   (w is that figure's width in each master, so the figure sits centred) and `setWidth {width: W}` per master.
   Ten glyphs is one direct edit.
3. Oldstyle only if the designer asks: create zero.osf to nine.osf the same way, as components of the lining figures,
   and say plainly that they are placeholders to draw, since oldstyle figures have their own shapes.
4. Turn the features on: `setFeaturesFromNames {tags: ["tnum", "pnum"], add: true}`, with onum and lnum too when
   .osf or .lf glyphs exist. `add` keeps the features already on. A feature that features.fea already defines is
   left to it, and the export says so.
   A new glyph does not take on the kerning of the figure it replaces. Read the groups with `kerning`: where the default figure is in one,
   name the group and offer to add the new one to it; tabular figures are usually left unkerned.
5. `check` the new glyphs. Report the widths per master, which glyphs were made, which need drawing, and the features
   now written at export.

## Rules

- Components follow their base, so tabular figures update when the defaults change. Decompose only if asked.
- Never change the default figures' widths here.
