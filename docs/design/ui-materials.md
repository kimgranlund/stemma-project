# UI materials: how the chrome parts are painted

Status: spec.
Purpose: How the chrome parts are painted: the Flat material, line for more contrast, and the parts table.

A material is how a part is painted, never how big it is. Stemma's chrome is **Flat**: no light, opaque overlays, filled faces, in colour. Under `prefers-contrast: more` and in forced colours its delineation turns to **line**: every neutral face takes the page, every edge the strong line, and nothing casts. The system comes from the ui-materials skill (Claude design plugin, read 15 December 2026); its tokens live in `src/ui/uiMaterial.js` and `scripts/build-tokens.mjs` writes them into `src/tokens.css`. Issue #379.

## Why Flat

An editor of outlines reads by its marks: the outline, nodes, handles and metrics on the canvas, and text in the panes. Light, bevels and glass would add shading that competes with them. Outline (line and mono) was the other candidate the coordinator's plan named; it is not the default because mono maps the accent, the agent's purple and the selection to one ink, and on the canvas those colours carry meaning (what is selected, what the agent drew). Its line half is kept for the people who ask for it: the line table applies under `prefers-contrast: more` and `forced-colors: active`, as the skill's invariants require.

## The parts

Each chrome part has three attributes (the skill's taxonomy): its **material layer** (base, or an overlay above the content), its **relief** (ground, raised, etched, recessed) and its **face** (neutral, solid, emissive, display). `PARTS` in `src/ui/uiMaterial.js` lists every one with the rule in `src/app.css` that paints it.

| Part | Layer | Relief | Face | Paint |
|---|---|---|---|---|
| The bar, the rail, the panes | base | ground | neutral | `--ground-face` (the surface), `--ground-edge` between regions |
| The canvas, the scene views, wells of code, output and traces | base | recessed | neutral | `--recessed-face` (the page), `--recessed-edge` |
| Text fields, the command line, the composer | base | recessed | neutral, operable | `--field-face`, `--field-edge` (the strong line: an operable boundary) |
| A segmented control's tray | base | recessed | neutral | relief alternates: raised segments sit in a recess |
| Buttons, selects, a menu's trigger | base | raised (raised level) | neutral | `--raised-face`, `--raised-edge` (the strong line) |
| A primary button | base | raised | solid | the accent (`src/ui/uiColors.js`) |
| Proposals, decision cards | base | raised (popup level) | neutral | `--card-face`; `--card-edge` (a decision card's accent ring went on 18 December 2026, `docs/design/ui-geometry.md`) |
| Menus, the Proof bar's Samples popover | overlay | ground | neutral | `--overlay-face`, `--overlay-edge`, `--overlay-shadow-popup` |
| The axis bar, the tension control, the pinned thread (a decision card lifted over the canvas), a split label, a pane over the canvas in a narrow window | overlay | ground | neutral | the same, cast at `floating` |
| ⌘K, the report dialog | overlay | ground | neutral | the same, cast at `modal`, over `--overlay-backdrop` |
| The problem notice | overlay | ground | the ink's fill | `--toast-face` and `--toast-ink`; under line the page with a ring drawn as an outline |

What changed on screen: buttons, selects and the menu trigger take the strong line (`control-border`, Lc 51.6 on the panel in light, 38.5 in dark, against the 15 an operable boundary needs; the old `border` step was quieter) and, under the pointer, the muted ink; text fields take the page's tone with the strong line instead of the panel's white; a segmented control's tray is the page with its segments raised in it; cards, tables, grid cells and wells take the card, raised or recessed face instead of `--panel` and `--bg`; the problem notice's ink fill and every overlay cast are tokens. Overlays take the panel's fill in both schemes (see Decisions). Menu rows are transparent rows: their hover is the row-hover fill, never the button face. The rail's hover and open item, a ghost button's hover and a context chip's remove use the row-hover fill, and a ring under line.

## The line table

Under `(prefers-contrast: more), (forced-colors: active)` (Media Queries Level 5, https://www.w3.org/TR/mediaqueries-5/#forced-colors, checked 15 December 2026) the ground, raised, card and overlay faces take the page (`--bg`), every edge the strong line, the casts `none`, and the notice the page with a ring and the ink for text. A row under the pointer takes a ring instead of a fill. The pressed fill and the accent stay (the skill's "state fills, kept" variant). The colour system's own contrast modes apply under the same preference, so both hold at once. Wells, cards and grounds keep the strong line too, not the quiet one line-and-mono gives them: the quiet line is Lc 25.4 on the page in dark with more contrast, under the raised non-text floor of 30, and under line a ring is all that tells two faces apart.

A ring that must survive line is an outline or a border, never a shadow listed with a cast: `inset 0 0 0 1px x, none` is an invalid shadow list, so the browser drops the whole declaration, ring and all. The notice draws its ring as an outline.

**Forced colours** are not the line table: the browser repaints every face, edge and text in system colours and drops every shadow (CSS Color Adjustment Level 1, https://www.w3.org/TR/css-color-adjust-1/#forced, checked 15 December 2026), so the tokens there change nothing it shows. What the material must do there is keep states visible: a block at the end of `app.css` paints the chosen segment, a toggle that is on, a primary button, the open rail item and the selected rows of ⌘K and the table in `Highlight` and `HighlightText`, rings a pressed glyph or grid cell in `Highlight`, and gives a row under the pointer an outline. The components pass (#380) styles each control's remaining states there.

A material never changes a length: every edge is the 1 px border the part already has, an outline inset by its width, or an inset ring drawn as a shadow, and only its colour changes. Measured in Chromium at 1440 × 900 with Playwright (15 December 2026): the bar, the rail, both panes, the axis bar, a segmented control, the composer, a button, the File menu's trigger and the command line have the same box under no preference, `prefers-contrast: more`, forced colours, and both. `test/uiMaterial.test.js` refuses a length property inside a contrast or forced-colour block of `app.css`.

## Checks

- `test/uiMaterial.test.js`:
  - the parts keep the skill's rules (a display or emissive face is recessed, an overlay casts at popup or higher, only a raised part casts in the base layer, a raised part names its level, an operable part is a control or a field), with one broken part per rule as negative controls;
  - every part's rule in `app.css` paints with the tokens its attributes name;
  - no rule in `app.css` paints a background, border or shadow with `--panel`, `--bg`, `--surface` or a raw elevation shadow, but the root's own page;
  - under line every neutral face is the page, every edge a line and every cast `none`, and a control's hover edge differs from its rest edge in both tables;
  - no shadow list mixes a ring with a cast that line turns to `none`;
  - no contrast or forced-colour block sets a length;
  - every material token is used.

## Decisions

- **2026-12-15. Flat for the chrome, line for more contrast.** Kim asked for the surfaces pass of the UI overhaul with the ui-materials skill (issue #379), likely flat or outline. Flat keeps the accent, agent and selection colours that carry meaning on the canvas; Outline's line delineation serves `prefers-contrast: more` and forced colours instead of being the default.
- **2026-12-15. The chrome is the ground; the canvas is cut into it.** The panes take the surface and the canvas the page, a step darker in both schemes, so the canvas reads as a recess the chrome holds, and fields, wells and the segmented tray take the same recess. The skill's base block would make the page the ground; Stemma's page is the canvas, so the inputs are mapped to the app's own tokens.
- **2026-12-15. Operable boundaries take the strong line.** Buttons, selects, a menu trigger and fields sit on the panel's own fill, so their edge is all that separates them: `control-border`, held above the non-text floor by the colour system. Cards and overlays are not operable and keep the quieter line.
- **2026-12-15. Hover and pressed faces wait for the components pass.** A face hover on `button:hover` would reach every button-shaped row (problem rows, menu rows) that sets its own fill; the components pass (issue #380) styles every state per component.
- **2026-12-15. Review fixes (Fable review of PR 393).** The notice's ring is an outline, since a ring listed with a cast that line turns to `none` dropped the whole shadow and left the notice bare on the canvas. A control's hover edge is the muted ink, so the hover the old `--line` to `--line-strong` step gave survives. The pinned thread is written as `.decision.full.thread-pin` and takes the overlay edge on its card border. Surfaces still painted with `--panel` or `--bg` (grid cells, the table, the proof bar, variants, code, a decision link, context chips, rail and ghost hovers, panes over the canvas) moved to material tokens. A forced-colour block keeps selected and pressed states visible. The tests now fail a surface painted with a colour token, a ring listed with a cast, a length in a contrast block and each broken rule.
- **2026-12-15. Overlays take the panel's fill in both schemes.** The generated `bg-overlay` is surface 3 in dark, lighter than the panel, so a button (`--raised-face`, the panel) on a menu, the pinned thread, ⌘K or the report dialog read as a hole; ui-materials' fills require a raised face lighter than its ground. An overlay now separates by its edge and its cast, as it did before this pass, and the `--overlay` colour token is gone.
- **2026-12-15. Stemma's own token names.** The material tokens follow the skill's contract where it has a name (`--raised-face`, `--pressed-face`, `--overlay-face`, `--overlay-backdrop`) and use `-edge` where the contract says `-shadow`, because a flat edge here is a border colour, not a shadow; `--card-*`, `--toast-*` and `--row-hover-*` are Stemma's own parts. `--raised-face` and `--ground-face` are the same colour in fill: a control on a pane separates by its strong edge.
- **2026-12-15. State tokens for the components pass.** Issue #380 adds the tokens a control's states paint with: `--raised-hover-face` (the panel's hover step; under line the page, the ring carries it), `--pressed-face` (the held step, kept under line as a state fill), `--solid-face`, `--solid-hover-face`, `--solid-pressed-face` and `--on-solid` (the accent family; the skill's names), and `--field-hover-edge`. A solid part's rule is held to `--solid-face` and `--on-solid`. The recipes that use them are in `docs/design/ui-components.md`.

