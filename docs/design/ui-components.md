# UI components: every control's states and keyboard

Status: spec.
Purpose: Every control's states and keyboard: recipes on native elements, two patterns with their own behaviour, and their tests.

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

A state rule is written `button:where(:hover:not(:disabled))`, specificity of `button` alone, so a family that paints its own face with a class (problem rows, rail items, menu rows, tabs) is never reached by the neutral hover or press. A button-shaped family that sets no face of its own (glyph cells, grid cells) is a neutral button and takes its hover and held faces.

**The focus ring** is the focus colour outside the box (`--focus-w`, offset `--focus-o`, both from the geometry). On a solid face (a primary button, a toggle that is on, the chosen segment) the ring would merge with a face of the same blue, so a ring of the surface the control sits on is drawn inside the border: outer ring, gap, face, which reads as two tones on any fill and moves no box.

**Forced colours** (CSS Color Adjustment Level 1, https://www.w3.org/TR/css-color-adjust-1/#forced, checked 15 December 2026): the browser repaints faces, edges and text in system colours and drops shadows, so a state told by a fill disappears. Solid and selected parts are `Highlight` with `HighlightText` (the surfaces pass's block); hover is a heavier `ButtonText` ring; disabled is `GrayText`; the focus ring is `Highlight`; the chosen tab is `Highlight` with its underline, the others `CanvasText` on `Canvas`.

## The elements

`src/ui/controls.js` defines two light-DOM custom elements; their children are the app's own buttons and details, so the recipes above style them before the script runs and the element moves nothing.

- **`<ui-segmented>`**, a group of toggle buttons with one pressed (the scenes, the tools, the masters, the report's preview): the APG toolbar's keyboard. Left and Right move focus and wrap, Home and End go to the ends, Space and Enter press, and the pressed button is the group's one tab stop. The app replaces the buttons whenever it redraws them; the element follows by a mutation observer, and when the redraw took the focused button (pressing a master redraws the group), focus goes to the pressed one.
- **`<ui-menu-button>`** around the app menu's `<details>`: the APG menu button. Enter, Space or Down on the trigger opens the menu on its first item, Up on its last; Up and Down move and wrap, Home and End go to the ends, Escape closes and returns focus to the trigger, choosing an item closes. Tab and Shift-Tab move as anywhere, through the name field inside the menu (Save as a copy) too, and the menu closes once focus leaves it; Up and Down also reach that field and leave it. A text field inside `role="menu"` is not a pattern APG names; moving Save as a copy out of the menu is a follow-up.

Tabs already had the APG tabs keyboard in `src/ui/layout.js`; they now share `nextIndex` with the elements, and take their arrows, like a group, only when reached by the keyboard. No group, menu or tab list moves on a key with Alt, Ctrl or Meta (`modified`): the APG patterns define none, so Cmd-Arrow and Ctrl-Option-Arrow go on to the canvas.

**Keys the canvas also wants.** The canvas nudges with the arrows, pans with Space and steps through points with Tab, on `window`. Each goes to a control only when the person is working the page by the keyboard:

- A group reached by the keyboard takes its arrows and marks them handled, and the canvas skips a handled key (after its Space handling, which both halves of a split share).
- Space on a control reached by the keyboard presses it; on a control focused by a click it pans, as before.
- Tab steps points after a press on the canvas or on a control focused by a click, as in Glyphs; on a fresh page, or on a control reached by the keyboard, it moves focus, so the controls can be reached at all.
- Enter, Backspace, Delete and a bare or Shift arrow on a control reached by the keyboard are the control's: Enter presses it, and the others leave the selection alone (`yieldsToControl` in `src/canvas/keymap.js`; the Pen's Enter waits too). On a control focused by a click they edit, as in Glyphs, and Enter there toggles smooth without pressing the control as well. Keys with Cmd, Ctrl or Option and J act from anywhere, since no control takes them; Escape too, unless a menu took it first.

How a control got focus is the input that came last: a key press means the keyboard, a pointer press the pointer (Chromium matches `:focus-visible` on any key press, so that can't tell them apart once a key is down). `controls.js` writes it as `data-focus-by` on the focused control, and where the last press landed as `data-pointer-in` (`canvas` or `chrome`) on the page; focus coming back with the window keeps its mark, and so does focus a dialog or menu hands back to the control that opened it after a key that moves no focus (Escape, Enter): the control that last lost focus with a pointer mark keeps it (`restoresMark`), unless another control took focus by the keyboard in between (an arrow in the menu), in which case it comes back marked keyboard and Enter reopens the menu. `src/canvas/selectTool.js` reads both.

## States as colours

`STATES` in `src/ui/uiColors.js` holds every control's rest, hover and held faces at least ΔE 4 apart: the accent's three, the neutral button's three (`--panel`, `--panel-hover`, `--panel-active`) under fill, and under line the page against the held fill (hover is a ring there). The held face's ink is a pair at the text floor; in the contrast modes it reaches Lc 89.9 and 87.7 against 90, listed in `KNOWN`, because the next surface step that clears 90 is within ΔE 4 of the page.

## Checks

- `test/controls.test.js`: where each key moves focus, wrapping, the orientation, a group with no items, modified keys, and when a handed-back focus keeps its mark. `test/keymap.test.js`: which canvas commands yield to a control reached by the keyboard.
- `scripts/controls-smoke.cjs` (browser; CI runs it with the timing smokes): Tab from a fresh page reaches a control, and after a press on the canvas steps points instead; one tab stop per group on the pressed tool; arrows, Home, End and Space in the tool group, a disabled tool skipped, an arrow the group took leaving no edit on the canvas; a clicked tool leaves the arrows to the canvas, also after ⌘K and Escape; on a tool reached by the keyboard Enter, Backspace and Up leave the selection alone and Ctrl-Right nudges; Enter on a clicked tool toggles smooth once; a clicked tab leaves Right to the canvas; pressing a master keeps focus; a segment's hover; the menu trigger's `aria-haspopup`, Enter, Down, Up, Home, End, Escape and focus return, the name field reached by Down, Tab past the end closing the menu; the tabs' Right, Left and Home; in light and dark a button's rest, hover and held faces differ and its box never moves, a disabled primary drops its solid face, a focused solid segment has its ring and inner gap; in forced colours the pressed segment and the chosen tab are `Highlight` and a disabled primary is not.
- `test/uiColors.test.js` holds every label on a solid (the accent, the alert, the agent) at 4.5:1 by WCAG 2 in every mode, and the neutral held state in `STATES`.
- `test/uiMaterial.test.js` holds each solid part's rule to `--button-face: var(--solid-face)` (or its background) and `--button-ink: var(--on-solid)` (or its colour); `build-colors.mjs --check` holds `STATES` and the held pair.

## Not in this pass

The skill's other patterns (listbox, combobox, slider, dialog, tooltip…) have no counterpart in the chrome yet, or one this pass did not touch: ⌘K's list keeps its own keyboard (`src/ui/cmdk.js`), and the report dialog is a `<dialog>`. Each gets its recipe when it is next changed.

## Decisions

- **2026-12-15. Recipes on native elements; elements only for behaviour.** Kim asked for the components pass of the UI overhaul with the ui-frameworks skill (issue #380). The kit's own tokens would duplicate the colour, geometry and material systems, and native buttons already are the APG button, so the controls keep their elements and take the kit's state matrix, component tokens and forced-colours rules; the segmented control and the menu button become light-DOM custom elements because they need keys a native element lacks.
- **2026-12-15. A clicked control leaves the arrows and Space to the canvas.** The APG toolbar takes the arrows whenever it has focus, but a click on a tool focuses it, and a designer then expects the arrows to nudge and Space to pan, as they did before. The group takes the keys only when it was reached by the keyboard.
- **2026-12-15. The focus ring gets an inner gap on solid faces.** The focus colour is the accent; with the geometry's offset of 0 it merged into a primary button or the chosen segment. An inset ring of the surface inside the border separates them without moving a box or changing the geometry's offset.
- **2026-12-15. Review fixes (Fable review of PR 394).** Space-drag in the second half of a split works again: the canvas now skips a handled key only after its Space handling, which both halves share. Tab reaches the controls from a fresh page and from a control reached by the keyboard, and keeps stepping points after a press on the canvas. How a control got focus is the last input, not a timer, so a Tab soon after a click and a focus moved by script are no longer misread. The menu's name field is reached by Up, Down, Tab and Shift-Tab, and the menu closes when focus leaves it. Pressing a master by keyboard keeps focus in the group. The forced-colour rules for the tabs and a disabled primary moved after the rules they override. The axis bar is a group, not a toolbar, since its two segmented groups rove on their own. The controls smoke runs in CI with the timing smokes.
- **2026-12-15. Dark's held accent is a quieter step.** Dark's hover took the darkest solid so its white label holds 4.5:1, so held is step 6, lighter and greyer than the hover. It reads as pushed back rather than pushed in; it passes ΔE and Lc. Kim may prefer a held state that only darkens the border; open in the PR.
- **2026-12-15. Focus fixes from the review of PR 394 (issue #396).** A dialog handing focus back restamped a clicked tool as keyboard, so after ⌘K and Escape the arrows moved between tools instead of nudging; the mark is now kept for the control that last lost focus with a pointer mark, after a key that moves no focus. Keeping every old mark was rejected: a Fable review of the plan showed a stale pointer mark from an old click would then turn Enter into a menu's first item into a pointer focus, and Space would pan. Canvas keys on a control reached by the keyboard yield by command (Enter, Delete, bare arrows), not by modifier, so Cmd-Arrow still nudges with the Select tool. A modified arrow is no longer swallowed by a group, as the issue asked: with another tool active, Alt-Left on a keyboard-focused control reaches the browser (Back on Windows and Linux). Clicked tabs follow the groups' rule. The work's Fable review found that a menu opened by a click and used by arrows came back with its click mark, so Enter toggled smooth instead of reopening it; the opener is now forgotten once another control takes focus by the keyboard.
