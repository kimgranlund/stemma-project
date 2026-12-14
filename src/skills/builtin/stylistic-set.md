---
name: stylistic-set
description: Collect alternate glyphs into a numbered stylistic set (ss01 to ss20) by renaming them with the .ssNN suffix, and turn on the feature the export writes from those names.
tags: [layer-kind:alternate-layer, model:open-type-feature, model:glyph]
triggers: ["stylistic set", "ss01", "single-storey a", "alternate forms", "switch alternates on together"]
tools: [context, find, edit, check]
ops: [renameGlyph, createGlyph, addComponent, setFeaturesFromNames]
---
# Stylistic set

A stylistic set switches a group of alternates on together, for example a single-storey a and g as ss01. The export
writes ssNN from glyph names: `a.ss01` replaces `a` when ss01 is on.

## Steps

1. Call `context` and list the glyphs whose names carry a suffix (`a.alt`, `g.ss02`), and which ss numbers are taken.
2. Agree the set with the designer: which alternates, which number (the next free one unless they say), and a
   one-line name for it ("Single-storey a and g"). Ask once, with `ask`, if the request leaves it open.
3. One `edit`: `renameGlyph {glyph: "a.alt", to: "a.ss01"}` for each alternate. Components that place it follow the
   new name. A default that has no drawn alternate yet can start as `createGlyph` plus `addComponent` of the default,
   to be redrawn.
4. `setFeaturesFromNames {tags: ["ss01"], add: true}` with the set's tag.
5. If the same alternates drive the contextual alternates rule (`setAlternates`), say so: renaming changes that rule's
   glyph names too.
6. `check` the renamed glyphs. Report the set, its glyphs and its name.

## Rules

- Stemma cannot store the set's name in the font yet (the feature's UI name); say so and report the name for the
  designer to keep.
- A set holds at most one alternate per default glyph.
