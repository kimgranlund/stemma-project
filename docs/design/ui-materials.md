# UI materials: how the chrome's surfaces are painted

A material is how a part is painted, never how big it is. Stemma's chrome is **Flat**: no light, opaque overlays, filled faces, in colour. Under `prefers-contrast: more` and in forced colours its delineation turns to **line**: every neutral face takes the page, every edge the strong line, and nothing casts. The system comes from the ui-materials skill (Claude design plugin, read 15 December 2026); its tokens live in `src/ui/uiMaterial.js` and `scripts/build-tokens.mjs` writes them into `src/tokens.css`. Issue #379.

## Why Flat

An editor of outlines reads by its marks: the outline, nodes, handles and metrics on the canvas, and text in the panes. Light, bevels and glass would add shading that competes with them. Outline (line and mono) was the other candidate the coordinator's plan named; it is not the default because mono maps the accent, the agent's purple and the selection to one ink, and on the canvas those colours carry meaning (what is selected, what the agent drew). Its line half is kept for the people who ask for it: the line table applies under `prefers-contrast: more` and `forced-colors: active`, as the skill's invariants require.

## The parts

Each surface has three attributes (the skill's taxonomy): its **layer** (base, or an overlay above the content), its **relief** (ground, raised, etched, recessed) and its **face** (neutral, solid, emissive, display). `PARTS` in `src/ui/uiMaterial.js` lists every one with the rule in `src/app.css` that paints it.

| Part | Layer | Relief | Face | Paint |
|---|---|---|---|---|
| The bar, the rail, the panes | base | ground | neutral | `--ground-face` (the surface), `--ground-edge` between regions |
| The canvas, the scene views, wells of code, output and traces | base | recessed | neutral | `--recessed-face` (the page), `--recessed-edge` |
| Text fields, the command line, the composer | base | recessed | neutral, operable | `--field-face`, `--field-edge` (the strong line: an operable boundary) |
| A segmented control's tray | base | recessed | neutral | relief alternates: raised segments sit in a recess |
| Buttons, selects, a menu's trigger | base | raised (raised level) | neutral | `--raised-face`, `--raised-edge` (the strong line) |
| A primary button | base | raised | solid | the accent (`src/ui/uiColors.js`) |
| Proposals, decision cards | base | raised (popup level) | neutral | `--card-face`; a proposal's `--card-edge`, a decision card's accent |
| Menus | overlay | ground | neutral | `--overlay-face`, `--overlay-edge`, `--overlay-shadow-popup` |
| The axis bar, the tension control, a pinned thread, a split label, a pane over the canvas | overlay | ground | neutral | the same, cast at `floating` |
| ⌘K, the report dialog | overlay | ground | neutral | the same, cast at `modal`, over `--overlay-backdrop` |
| The problem notice | overlay | ground | the ink's fill | `--toast-face` and `--toast-ink`; under line the page with a ring |

What changed on screen: buttons, selects and the menu trigger take the strong line (`control-border`, Lc 51.6 on the panel in light, 38.5 in dark, against the 15 an operable boundary needs; the old `border` step was quieter), text fields take the page's tone with the strong line instead of the panel's white, a segmented control's tray is the page with its segments raised in it, cards take the panel's fill explicitly, and the problem notice's ink fill and every overlay cast are tokens. Menu rows are transparent rows: their hover is the row-hover fill, never the button face, so they never show as buttons on the dark overlay. Two colours the browser mixed (`color-mix()` on the resizer and the notice's buttons) are gone, and `raw-color` now refuses `color-mix()` and `light-dark()`: a mixed colour is one no contrast check sees.

## The line table

Under `(prefers-contrast: more), (forced-colors: active)` (Media Queries Level 5, https://www.w3.org/TR/mediaqueries-5/#forced-colors, checked 15 December 2026) the ground, raised, card and overlay faces take the page (`--bg`), every edge the strong line, the casts `none`, and the notice the page with a ring and the ink for text. A row under the pointer takes a ring instead of a fill. The pressed fill and the accent stay (the skill's "state fills, kept" variant). The colour system's own contrast modes apply under the same preference, so both hold at once.

A material never changes a length: every edge is the 1 px border the part already has, or an inset ring drawn as a shadow, and only its colour changes. Measured in Chromium at 1440 × 900 with Playwright (15 December 2026): the bar, the rail, both panes, the axis bar, a segmented control, the composer, a button, the File menu's trigger and the command line have the same box under no preference, `prefers-contrast: more`, forced colours, and both.

## Checks

- `test/uiMaterial.test.js`: the parts keep the skill's rules (a display or emissive face is recessed, an overlay casts at popup or higher, only a raised part casts in the base layer, an operable part is a control or a field), with a broken list as the negative control; every part's rule in `app.css` paints with the tokens its attributes name; every material token is a token, `none` or `transparent` in both tables, every cast is `none` under line, and every token is used.
- `raw-color` (U4) refuses colours mixed in the browser.

## Decisions

- **2026-12-15. Flat for the chrome, line for more contrast.** Kim asked for the surfaces pass of the UI overhaul with the ui-materials skill (issue #379), likely flat or outline. Flat keeps the accent, agent and selection colours that carry meaning on the canvas; Outline's line delineation serves `prefers-contrast: more` and forced colours instead of being the default.
- **2026-12-15. The chrome is the ground; the canvas is cut into it.** The panes take the surface and the canvas the page, a step darker in both schemes, so the canvas reads as a recess the chrome holds, and fields, wells and the segmented tray take the same recess. The skill's base block would make the page the ground; Stemma's page is the canvas, so the inputs are mapped to the app's own tokens.
- **2026-12-15. Operable boundaries take the strong line.** Buttons, selects, a menu trigger and fields sit on the panel's own fill, so their edge is all that separates them: `control-border`, held above the non-text floor by the colour system. Cards and overlays are not operable and keep the quieter line.
- **2026-12-15. Hover and pressed faces wait for the components pass.** A face hover on `button:hover` would reach every button-shaped row (problem rows, menu rows) that sets its own fill; the components pass (issue #380) styles every state per component.
