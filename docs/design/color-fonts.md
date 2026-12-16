# Colour fonts: SVG and sbix

Status: spec.
Purpose: How Stemma draws colour glyphs and exports them as OpenType-SVG and Apple sbix tables, and the order to build them in.

15 December 2026 · Claude, for Kim Granlund. Written from the Glyphs parity study (PR #431, gaps `svg-color-fonts` and `sbix-fonts`). The two gaps share one model of colour layers and placed images, so they share this doc. Kim answered its three open questions on 16 December 2026 (Decisions); a choice still marked **Proposed** is one Kim was not asked, and stays open to review.

## Summary

Glyphs builds colour fonts three ways that matter here: colour layers drawn with fills, strokes and gradients and exported as an `SVG ` table; SVG files placed on a layer; and bitmap images per pixel size exported as an `sbix` table. Stemma draws and exports monochrome outlines only. Its vocabulary has a `color layer` kind (`src/vocab/schemes/layerKind.json`) with no model or drawing behind it, and it can place one picture behind a layer to trace over (`src/core/backgroundImage.js`), with bytes stored in the project by hash.

This doc sets out one model, a colour layer per master that holds shapes with paint and placed images, and two exports from it: `SVG ` for vector colour, and `sbix` for bitmaps. For SVG the monochrome outline stays the master layer, which gives every SVG glyph the outline glyph the `SVG ` table requires. The `sbix` table requires none (a font with it "may also include" outlines), and its master layer holds the image frame instead (Exports).

## What Glyphs does

From the Glyphs 4 Handbook ([single page](https://handbook.glyphsapp.com/single-page), read 10 December 2026):

- **SVG.** Layered, COLR/CPAL and sbix colour fonts can each be converted to SVG at export (Color Fonts > SVG Color Fonts > Converting to SVG). An `svg` layer takes an SVG file, vector or bitmap, dragged onto it, referenced rather than copied; apps without SVG support show the master layer (Importing Existing SVG Files). Colour layers are drawn like other layers and styled in the Attributes inspector with a stroke (width in font units, centred, inside or outside), a fill, and linear or radial gradients; Color Layers to SVG exports them as an SVG table, while shadow and pattern effects export only to PNG or PDF (Creating SVG Glyphs).
- **sbix.** An sbix font holds one bitmap (PNG, JPEG or TIFF) per glyph per pixel size, so devices can pick a size; sizes above the largest image are blurry (sbix Fonts > Standard Bitmap Graphics). A glyph's images share one aspect ratio and are referenced, not copied (Preparing Images). `iColor` layers named by pixel size (`iColor 512`, `iColor 24`) hold the images, placed by the bounding box of tiny paths on the master layer (Adding Images to Glyphs). The table is exported whenever `iColor` layers exist, unless turned off; a parameter converts the images at one size to SVG (Exporting).

## What the tables require

From OpenType 1.9.1 ([SVG](https://learn.microsoft.com/en-us/typography/opentype/spec/svg) and [sbix](https://learn.microsoft.com/en-us/typography/opentype/spec/sbix), both read 15 December 2026 and again 16 December 2026 for the outline and placement rules):

- **SVG.** "For every SVG glyph description, there must be a corresponding TrueType, CFF or CFF2 glyph description in the font"; layout uses `cmap`, `hmtx` and GSUB as usual, and advances are the same. Each document record covers a glyph-ID range, and the document holds an element with `id="glyph<ID>"`. Documents are UTF-8 XML SVG 1.1, plain or gzip. The y axis points down, units are font units, and the origin is the glyph origin, so a drawing above the baseline has negative y. `<text>`, `<script>`, `<foreignObject>`, `<switch>`, `<a>`, `<view>`, relative units, `rgba()` and SVG data inside an `<image>` element must not be used; gradients, clipping paths and opacity must be supported; patterns, masks, filters and CSS styling are optional and best avoided. Palette colours are `var(--color<N>, fallback)`, read from `CPAL`.
- **sbix.** A header (version 1, flags with bit 0 set, the strikes), then per strike its `ppem`, its `ppi` and one offset per glyph plus one. Each glyph's data is `originOffsetX`, `originOffsetY` (the image's lower left corner relative to the glyph origin), a graphic type (`png `, `jpg `, `tiff`, or `dupe` for another glyph's image) and the bytes. Glyph count comes from `maxp`. Outlines are optional: a font with `sbix` "may also include outline glyph data in a 'glyf' or 'CFF ' table". Placement: "If there is no glyph contour, the glyph design space origin for the graphic is placed at the starting drawing position for this glyph"; "If there is a glyph contour, the glyph design space origin for the graphic is placed at the lower left corner of the glyph bounding box (xMin, yMin)." The spec states this rule for contours in `glyf` only, and says the offsets are in "units" without saying whether those are font units or the strike's pixels.

## Model

- A **colour layer** is a layer of kind `color layer`, one per master, beside the master layer. It holds:
  - shapes: paths, as on any layer, each with paint: a fill (a colour, a palette index, or a linear or radial gradient) and an optional stroke (width in font units, centred, inside or outside);
  - placed images: the background image's placement (`image`, `x`, `y`, `height`) with the bytes in `attachments/` by hash, so an image is copied into the project once, not referenced by path (Kim's decision, 2026-12-16). This differs from Glyphs on purpose: a project folder must open the same on another machine.
- A **bitmap strike** is a set of placed images at one pixel size. A strike is a colour layer with a `ppem` field, one per size, rather than a layer named by convention (`iColor 24`), so the size is data and not text in a name (Kim's decision, 2026-12-16). A `.glyphs` round-trip maps the field to and from the `iColor <ppem>` layer name.
- A **palette** is a font-level list of colours, as `CPAL` stores them, with the first palette the default. Paint that names a palette index exports as `var(--color<N>, fallback)` with the default palette's colour as the fallback.
- Paint and images are edited through L0 ops like any geometry (rule A1); the ops get names, arguments and inverses in their own PR, each with a geometric eval (rule X10).

## Drawing

- The canvas draws the colour layer over the master layer when a View option is on, and the master layer alone when it is off. The proof and the Grid follow the same switch.
- Strokes are drawn as the export will write them: a centred stroke as SVG `stroke`, and (**Proposed**) an inside or outside stroke expanded to an outline at export, so it looks the same in every app that draws the table.

## Exports

- **SVG.** One document per glyph, `id="glyph<ID>"`, gzip-compressed, y flipped by a `transform` on the glyph's group, paint as presentation attributes rather than CSS (the spec recommends attributes for the widest support), images embedded as PNG or JPEG data. Anything the restricted list forbids is refused at export with the glyph named. The ban on SVG data inside `<image>` matters most for SVG import (slice 5): a placed SVG file is inlined as elements, never embedded as an image.
- **sbix.** One strike per `ppem`, `ppi` 72, images written as stored (PNG or JPEG; **Proposed:** TIFF is not accepted in the first slices). Flags bit 1 is left clear, as the spec advises.
  - **The master outline (proposed).** Following Glyphs, the master layer of an sbix glyph holds no drawing: the Glyphs Handbook says "The master layer does not contain glyph outlines", and that apps such as Chrome and Photoshop "use the bounding box of paths on the master layer as a mask for the bitmap images", so it advises "tiny paths in the bottom-left and top-right of the master layer", which Glyphs also uses to place the images ([Glyphs 4 Handbook](https://handbook.glyphsapp.com/en/single-page/), sbix Fonts > Adding Images to Glyphs, read 16 December 2026). Stemma writes that frame itself at export: two one-point contours at the lower-left and upper-right corners of the union of the glyph's placed images across its strikes, in font units, so the mask never clips an image and the designer draws nothing. A glyph whose master layer does have contours keeps them, and the export warns when an image reaches past their bounding box.
  - **The origin offset.** When the glyph has contours in `glyf`, the image's origin sits at the outline's (xMin, yMin), so the exporter subtracts it: `originOffsetX` = image left − xMin, `originOffsetY` = image bottom − yMin. With the frame above, the frame's corner is (xMin, yMin). A glyph with no contours takes the placement as it is. Whether these offsets are font units or the strike's pixels, which the spec leaves unsaid, is settled by slice 4's test against a renderer before the table ships.
  - **Outline flavour (proposed).** The placement rule is stated for `glyf` only, so the first sbix slice writes TrueType outlines and refuses an sbix export to CFF.
- Both are written by `src/export/`, beside the other tables. SVG keeps the master layer's outline in `glyf` or `CFF `; sbix writes the frame (or the master's own contours) in `glyf`.

## Build order

1. Palettes and paint on a colour layer, drawn on the canvas. Gate: a concept or two in the vocabulary, and ops with live runs.
2. The `SVG ` table from vector colour layers, with a round-trip test that reads the table back and checks each glyph's element, transform and paint.
3. Placed images on a colour layer, embedded in SVG.
4. Bitmap strikes and the `sbix` table, with a test that reads each strike's offsets and image bytes back, and checks each offset against the frame's (xMin, yMin).
5. Later: `COLR` and `CPAL` as a third export from the same model, gradients beyond two stops, and SVG import.

## Answered questions

Kim accepted the three proposed answers on a decision card on 16 December 2026 (Decisions):

1. Images are copied into the project by hash, not referenced by path as Glyphs does.
2. A bitmap strike is a `ppem` field on a colour layer, not a layer named by pixel size; a `.glyphs` round-trip maps it to the `iColor` name.
3. SVG comes first after the model, as it carries vector colour and images; sbix follows.

## Decisions

- **2026-12-16. Kim's answers: images copied by hash, a strike as a `ppem` field, SVG before sbix.** Kim chose "Accept all five" on the decision card for this doc and `opening-compiled-fonts.md`, on 16 December 2026. Corrections the same day, from review, with OpenType 1.9.1 `SVG ` and `sbix` and the Glyphs 4 Handbook re-read on 16 December 2026: only the `SVG ` table requires an outline glyph, while an sbix font "may also include" one; an sbix image's origin sits at the outline's (xMin, yMin) when `glyf` has contours, so the exporter subtracts it. Still proposed, as Kim was not asked: inside and outside strokes expanded to outlines at export, no TIFF in the first slices, the sbix master outline as an image frame written at export, and sbix exported with `glyf` outlines only.
- **2026-12-15. One colour-layer model serves both the SVG and sbix exports, and the master layer stays the outline fallback (proposed; the questions answered 2026-12-16, above, and the fallback limited to SVG).** Sources: the Glyphs 4 Handbook, read 10 December 2026, and OpenType 1.9.1 `SVG ` and `sbix`, read 15 December 2026, as cited above. Images are copied into the project by hash, as background images already are, so a project opens the same anywhere.
