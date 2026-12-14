---
name: add-ligatures
description: Add ligatures such as fi and fl from components, named so the export writes standard ones into liga and the rest into dlig.
tags: [glyph-category:ligature-sub, model:open-type-feature, model:component]
triggers: ["ligatures", "fi fl", "the f hits the i", "discretionary ligatures", "liga", "dlig"]
tools: [context, metrics, edit, check]
ops: [createGlyph, addComponent, decomposeComponents, setWidth, setFeaturesFromNames]
---
# Add ligatures

A ligature joins letters that collide, such as the hook of the f with the dot of the i. Names join the parts with
underscores: `f_i.liga` goes into liga (on by default in apps), `f_i` without a suffix into dlig (discretionary,
off by default). The legacy names fi and fl count as liga too.

## Steps

1. Call `context`. Find collisions with `metrics` on f and the letters after it (i l j b h k t and quotesingle): an f
   whose right sidebearing is negative overhangs its advance, and an ascender or dot that starts within that
   overhang collides. Report the pairs.
2. Propose the list: f_i and f_l always; f_f, f_f_i, f_f_l, f_j, f_t, f_b, f_h, f_k when they collide. Standard ones
   take `.liga`; ask which, if any, should be discretionary.
3. One `edit`: `createGlyph {glyph: "f_i.liga"}`, then `addComponent` for each part placed at the sum of the advances
   before it, per master (`x: {<master>: <f width>}`), then `setWidth` to the sum of the advances. Use dotlessi in f_i
   when the font has it; otherwise say that the i's dot still needs removing.
4. Where the shapes must merge (the f's hook into the i's stem), say that the glyph needs drawing; decompose only if
   the designer asks (`decomposeComponents`).
5. `setFeaturesFromNames {tags: ["liga"], add: true}`, with dlig too if any discretionary ligature exists.
6. `check` the new glyphs and report what was made, the widths, and what needs drawing.

## Rules

- Keep ligatures as components until the designer joins them, so they follow their parts.
- Never put a ligature into liga that changes the text's meaning or that most readers would not expect.
