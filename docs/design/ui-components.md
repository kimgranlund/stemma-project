# UI components: every control's states and keyboard

A control shows every state it can be in, and a person reaching it by the keyboard can do everything a pointer can. The chrome's controls stay the app's own native elements (`button`, `select`, `input`, `details`), styled by one recipe per kind of control in `src/app.css`; two patterns that need behaviour a native element lacks are light-DOM custom elements in `src/ui/controls.js`. The method is the ui-frameworks design skill's (Claude design plugin, read 15 December 2026): state rules from its state matrix, overridable component tokens, forced-colours rules, and the keyboard of the WAI-ARIA Authoring Practices (APG, https://www.w3.org/WAI/ARIA/apg/patterns/, checked 15 December 2026). Issue #380.

## Why recipes on native elements, not the skill's kit

The skill ships a complete kit (`<ui-button>`, `<ui-tabs>`…) with its own token names, cascade layers and generated `tokens.css`. Stemma already has one colour system, one geometry and one material, each with its own tokens and checks; a second token set would be a second home for every colour and length. And a native `<button>` is already the APG button: focusable, Space and Enter, `disabled`, `aria-pressed` for a toggle. So the controls keep their elements and take the kit's rules: every state styled from the state matrix, component tokens with fallbacks to the system's, forced colours by hand. Only behaviour a native element lacks becomes an element.

## The recipes

Each kind of control paints with its component tokens, each falling back to the material's (`src/ui/uiMaterial.js`). A variant or a context sets the component tokens and never repeats a state rule.

| Control | Rest | Hover | Held | Disabled | On (pressed, selected) |
|---|---|---|---|---|---|
| Button | `--button-face` (raised face), `--button-edge` (strong line) | `--raised-hover-face`, the muted edge | `--pressed-face` | the subtle ink, face kept | — |
| Primary button | `--solid-face`, `--on-solid` | `--solid-hover-face` | `--solid-pressed-face` | the neutral face, the quiet line, subtle ink (a solid drops its tone) | — |
| Toggle (Split) | as a button | as a button | as a button | as a button | `--solid-face` |
| Segment | no face, no edge: the tray is its shape | the row's hover | `--pressed-face` | no face | `--solid-face`, its own hover and held |
| Tab | no face, muted ink | the ink | — | — | the ink and a solid underline |
| Menu row | no face | the row's hover (a ring under line) | `--pressed-face` | subtle ink | `aria-current` bold |
| Menu trigger | raised | raised hover, muted edge | `--pressed-face` while open | — | — |
| Link button | accent text | the ink | muted | subtle, no underline | bold ink |
| Field, select | the field's or raised face | the muted edge (a select also the hover face) | — | subtle ink | — |
| Checkbox, radio | native, `accent-color` the solid | native | native | native | native |

A state rule is written `button:where(:hover:not(:disabled))`, specificity of `button` alone, so a family that paints its own face with a class (glyph cells, problem rows, rail items) is never reached by the neutral hover or press.

**The focus ring** is the focus colour outside the box (`--focus-w`, offset `--focus-o`, both from the geometry). On a solid face (a primary button, a toggle that is on, the chosen segment) the ring would merge with a face of the same blue, so a ring of the surface the control sits on is drawn inside the border: outer ring, gap, face, which reads as two tones on any fill and moves no box.

**Forced colours** (CSS Color Adjustment Level 1, https://www.w3.org/TR/css-color-adjust-1/#forced, checked 15 December 2026): the browser repaints faces, edges and text in system colours and drops shadows, so a state told by a fill disappears. Solid and selected parts are `Highlight` with `HighlightText` (the surfaces pass's block); hover is a heavier `ButtonText` ring; disabled is `GrayText`; the focus ring is `Highlight`; the chosen tab is `Highlight` with its underline, the others `CanvasText` on `Canvas`.

## The elements

`src/ui/controls.js` defines two light-DOM custom elements; their children are the app's own buttons and details, so the recipes above style them before the script runs and the element moves nothing.

- **`<ui-segmented>`**, a group of toggle buttons with one pressed (the scenes, the tools, the masters, the report's preview): the APG toolbar's keyboard. Left and Right move focus and wrap, Home and End go to the ends, Space and Enter press, and the pressed button is the group's one tab stop. The app replaces the buttons whenever it redraws them; the element follows by a mutation observer.
- **`<ui-menu-button>`** around the app menu's `<details>`: the APG menu button. Enter, Space or Down on the trigger opens the menu on its first item, Up on its last; Up and Down move and wrap, Home and End go to the ends, Escape closes and returns focus to the trigger, Tab closes, choosing an item closes. The name field inside the menu (Save as a copy) keeps its own keys.

Tabs already had the APG tabs keyboard in `src/ui/layout.js`; they now share `nextIndex` with the elements.

**Keys the canvas also wants.** The canvas nudges with the arrows and pans with Space, on `window`. A group reached by the keyboard takes its arrows first and marks them handled, and the canvas skips a handled key; Space on a control reached by the keyboard presses it. A control focused by a click leaves both keys to the canvas, as before: a designer who clicks the Pen tool still nudges with the arrows and pans with Space. Chromium matches `:focus-visible` on any key press, so it cannot tell the two apart once a key is down; `controls.js` records how each control got focus in `data-focus-by` (`pointer` when a press came within half a second before, else `keyboard`), and `src/canvas/selectTool.js` reads it.

## States as colours

`STATES` in `src/ui/uiColors.js` holds every control's rest, hover and held faces at least ΔE 4 apart: the accent's three, the neutral button's three (`--panel`, `--panel-hover`, `--panel-active`) under fill, and under line the page against the held fill (hover is a ring there). The held face's ink is a pair at the text floor; in the contrast modes it reaches Lc 89.9 and 87.7 against 90, listed in `KNOWN`, because the next surface step that clears 90 is within ΔE 4 of the page.

## Checks

- `test/controls.test.js`: where each key moves focus, wrapping, the orientation, and a group with no items.
- `scripts/controls-smoke.cjs` (browser): one tab stop per group on the pressed tool; arrows, Home, End and Space in the tool group; a clicked tool leaves the arrows to the canvas; the app menu's Down, Up, Escape and focus return; the tabs' Right; in light and dark a button's rest, hover and held faces differ and its box never moves, a disabled primary drops its solid face, a focused solid segment has its ring and inner gap; in forced colours the pressed segment is `Highlight` and the chosen tab is told from the others.
- `test/uiMaterial.test.js` holds each solid part's rule to `--solid-face` and `--on-solid`; `build-colors.mjs --check` holds `STATES` and the held pair.

## Not in this pass

The skill's other patterns (listbox, combobox, slider, dialog, tooltip…) have no counterpart in the chrome yet, or one this pass did not touch: ⌘K's list keeps its own keyboard (`src/ui/cmdk.js`), and the report dialog is a `<dialog>`. Each gets its recipe when it is next changed.

## Decisions

- **2026-12-15. Recipes on native elements; elements only for behaviour.** Kim asked for the components pass of the UI overhaul with the ui-frameworks skill (issue #380). The kit's own tokens would duplicate the colour, geometry and material systems, and native buttons already are the APG button, so the controls keep their elements and take the kit's state matrix, component tokens and forced-colours rules; the segmented control and the menu button become light-DOM custom elements because they need keys a native element lacks.
- **2026-12-15. A clicked control leaves the arrows and Space to the canvas.** The APG toolbar takes the arrows whenever it has focus, but a click on a tool focuses it, and a designer then expects the arrows to nudge and Space to pan, as they did before. The group takes the keys only when it was reached by the keyboard.
- **2026-12-15. The focus ring gets an inner gap on solid faces.** The focus colour is the accent; with the geometry's offset of 0 it merged into a primary button or the chosen segment. An inset ring of the surface inside the border separates them without moving a box or changing the geometry's offset.
