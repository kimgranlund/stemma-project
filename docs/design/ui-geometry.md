# UI geometry: the lengths of Stemma's chrome

Status: spec.
Purpose: The chrome's lengths: every padding, height, radius, gap and type size as a line in one root font size.

Every padding, height, radius, gap, icon and type size outside the glyph canvas is a line `a·n + b` in one root font size, n = 13 px. The table of lines lives in `src/ui/uiGeometry.js`; `scripts/build-tokens.mjs` writes it out as the custom properties in `src/tokens.css`; every rule in `src/app.css` reads those properties instead of a number. The lint check `raw-px` (rule U1, `.claude/rules/ui.md`) fails a new px value anywhere else. Icons are Phosphor's, vendored as SVG files and sized from the same tokens.

The system comes from the ui-geometry skill (Claude design plugin, read 15 December 2026): its fitter measured the app, Kim picked the preset, and its calculator (`derive.mjs --preset affine --n 13 --lines`) gave the lines.

## What the fit found

Measured in Chromium at 1440 × 900 from the running app (`collect.js` and `fit.mjs`, 33 lengths across 12 specimens: the top-bar button, select, icon button, command-line field, File menu, the axis bar's segmented control, the right pane's tabs, the rail, the axis bar, a pane body, a checkbox, the bar's gap).

- **Root n = 13 px**, from `:root { font: 13px/1.45 system-ui }`. Archetype: **instrument** (inside every band), then product and terminal. A type editor is a dense precision tool, and the numbers agree.
- **One root cause for most drift.** Control heights fell out of `line-height: 1.45` × 13 = 18.85 px plus padding, so buttons, menu rows and the segmented control were 26.84 px and 24.84 px tall, off the pixel grid, beside a 24 px icon button: three heights for one job. Heights were a by-product of text, not a decision.
- **Insets for one job:** 7, 8, 9 and 10 px from a control's edge to its text.
- **Radii not concentric:** the File menu's 8 px corner with 7 px of padding held rows with 4 px corners, 3 px off the concentric 1 px.
- **Tabs and rail rows** (39.84 and 39.94 px) were no control height.
- **238 lines** of `app.css` held raw px values; 6 px alone appeared 86 times, for gaps, paddings and radii alike.

## The system: affine at 13 px

Kim chose the affine preset (the ui-geometry skill's default: exact lines, Affine UI's own source rows as the skill fitted them from `@affine-ui/tokens` 0.43.0) over the ladder preset recommended in the report (q = 3 px, controls 24 px) and the standard one. Affine keeps the control height closest to what the app had: 26 px against 26.84.

| Token | Symbol | Line | px at 13 | What |
|---|---|---|---|---|
| `--n` | F | n | 13 | the root of the geometry; no text is set in it since 18 December 2026 (`--text-ui`, `--text-read`) |
| `--line-body` | body line | 2n − 8 | 18 | equal to the slot, so a line of text fills it |
| `--inset` | I | n − 9 | 4 | icon edge; icon to label |
| `--text-edge` | T = 2I | 2n − 18 | 8 | where text starts in a field, menu row, list row or table edge |
| `--button-end` | button end | 2n − 13 | 13 | a text button's empty end |
| `--slot` | S | 2n − 8 | 18 | the icon box |
| `--control-h` | h = S + 2I | 4n − 26 | 26 | every button, field, select and segmented control |
| `--icon-md` | a.md | 1.5n − 4 | 15.5 → 16 | an icon in a control |
| `--radius` | r | n − 6 | 7 | controls |
| `--frame-pad` | d_c | n − 9 | 4 | menus, segmented controls, floating bars |
| `--segment-row` | h − 2d_c | 2n − 8 | 18 | a segment, or a menu's caption: one row and its padding is one control. A menu row a person clicks is a full `--control-h`, so stacked rows meet the 24 px target |
| `--radius-row` | r_row | n − 9 | 4 | a row inside a menu or a segment |
| `--card-pad` | d | 2n − 8 | 18 | proposals, decision cards |
| `--radius-card` | R = h/2 | 2n − 13 | 13 | cards; dialogs take h/2 + I = 17 |
| `--panel-inset` | panel inset | 2n − 8 | 18 | a pane's side padding |
| `--page-inset` | M | 4n − 26 | 26 | a scene that fills the canvas |
| `--target` | T_hit | 24 | 24 | the pointer target floor |

The full table, with every type size, gap and the fixed content sizes (thumbnails, scroll boxes, the pane start widths), is `src/tokens.css`. Two lines land on half a pixel at 13 and are snapped to whole px: `--icon-md` and `--mark` (15.5 → 16). `src/tokens.css` names them in its third line.

Identities the system keeps, checked by `identityProblems` in `scripts/build-tokens.mjs --check` (part of `npm run validate`) and `test/uiGeometry.test.js`: h = S + 2I; T = 2I; a segment plus its padding is h; a card corner is h/2; a line of body text fills the slot; h is at least the pointer target; r is at most h/2; every length is a whole px.

Elevation follows the skill's axiom 8: four layers whose offset doubles each step, blur twice the offset, alpha falling by ¾ inside a fixed budget (0.19 light, 0.45 dark). A higher level widens the halo; it does not darken it. Affine's unit is 1 px, so the shadows are short: a popup's longest layer is 2 px down and 4 px blurred. `--shadow-raised`, `-popup`, `-floating` and `-modal`.

## How components read it

- **Controls.** A button is `min-block-size: var(--control-h)` with `calc(var(--inset) - var(--border))` above and below, so its border sits inside h. Text buttons pad the button end; fields, selects and text inputs start their text at T. An icon-only button is h × h.
- **Menus.** A menu pads d_c (inside its border), rows are h − 2d_c with r_row, and their text sits at T from the menu's edge. The popup sits d_c below its trigger.
- **Segmented controls.** One control height: segments of h − 2d_c inside a d_c inset, r_row corners, no dividers. A segment is a button, so its text keeps the button end from the host edge.
- **Floating bars** (the axis bar, the tension control, the problem notice, the composer) host whole controls in a d_c inset, so their corner is r + d_c, concentric with the controls inside.
- **Cards** pad d with R = h/2; affine does not grow the corner with the padding.
- **Panes** pad the panel inset at their sides and T at the top.

## Icons

Kim asked for Phosphor icons for every icon (15 December 2026). Phosphor 2.1.1 (`@phosphor-icons/core`, MIT, published 29 March 2024, checked 15 December 2026: https://github.com/phosphor-icons/core) ships each icon as a 256-unit SVG in `currentColor`. The ones in use are copied as is into `src/vendor/phosphor/`, with the licence and the package's integrity in its README. Nothing loads at run time beyond the files themselves, so the no-dependency rule holds.

An icon is `<span class="icon icon-<name>" aria-hidden="true">`: `.icon` paints `currentColor` through a CSS mask of the file, at `--icon-md` (the rail uses `--icon-lg`). The rail panels name their icon in their `icon` field. `test/icons.test.js` fails an icon class with no rule or no file, and a vendored file nothing uses. The stop mark in Send keeps its own SVG, because it is an animated ring, not an icon.

| Where | Icon |
|---|---|
| Undo, Redo | arrow-u-up-left, arrow-u-up-right |
| Problems bell | bell |
| Close, dismiss, remove a chip | x |
| The problem notice | warning |
| Image button | image |
| A menu's trigger, a stack section's fold | caret-down |
| The Proof bar's Samples button | quotes |
| Rail: Glyphs, Selection, Find | text-aa, bezier-curve, magnifying-glass |
| Rail panels | stack (Layers), sliders-horizontal (Masters), puzzle-piece (Components), text-italic (Italic), flask (Recipes), arrows-left-right (Alternates), arrows-in-line-horizontal (Kerning), align-top (Zones), arrows-out-line-horizontal (Spacing), scissors (Cuts) |

## The canvas

The glyph canvas's own geometry stays in font space: units per em, zoom, and the drawing of nodes and handles (unitless SVG stroke widths, which `raw-px` never sees). Its screen-space labels are chrome and read the type tokens: the scene labels, the point order numbers, the anchor names, the probe readout and the note marks, which moved from 12, 10 and 10.5 px to the label size, 11 px. The other overlap is the pointer target. A node or handle is drawn 6 px from its centre and stays a 6 px pick, but in open space it is now a 24 px target (`--target`, WCAG 2.2 success criterion 2.5.8, Target Size (Minimum), https://www.w3.org/TR/WCAG22/#target-size-minimum, checked 15 December 2026): `hitTest` takes a `reach`, tried after the points within 6 px and after the curves within 4 px, and within it the nearest point wins whatever its kind, so the larger target never steals a click from a nearer point or from the curve under the pointer. The Select tool tries anchors before the reach, so an anchor under the pointer stays grabbable. The Select tool reads `--target` from the stylesheet. A click in open space within 12 screen px of a point now picks it instead of starting a marquee or clearing the selection; at small zooms that covers more of a glyph's inside, which is the point of a target size.

## Checks

- `npm run validate` runs `scripts/build-tokens.mjs --check` (the tokens file is fresh and the identities hold) and the lint check `raw-px` (U1), whose negative control flags a padding and an inline style and leaves comments, `@media` conditions and a commented `raw px:` line alone.
- `test/uiGeometry.test.js`: the identities with a broken table as a negative control, the affine values at 13 px, the lines moving with n, the pane start widths matching `layout.js`, and every `var(--…)` in `app.css` declared.
- `test/icons.test.js`: icons in use, rules and files agree, and no button shows a Unicode glyph (× ✕ ⚠ ↶ ↷ ◇ ⌕) as its icon.
- `test/canvas.test.js`: a node is a 24 px target in open space, the curve still wins on it, and inside the reach the nearest point wins.

## Decisions

- **2026-12-15. The chrome's lengths come from one system, affine at 13 px.** Kim approved measuring the app with the ui-geometry skill and then making the system the source of every length. The fit put the app at n = 13 px, instrument archetype, with control heights derived from `line-height: 1.45` as the main drift. The report recommended the ladder preset (q = 3 px, controls 24 px); Kim chose affine at 13 px on the decision card (controls 26 px, radius 7 px, exact lines). Its two half-pixel lengths, the medium icon and the checkbox mark, are snapped to 16 px.
- **2026-12-15. The table is code, the stylesheet is generated.** `src/ui/uiGeometry.js` holds each length as a line in n; `src/tokens.css` is generated from it and freshness-checked, so a length has one home and the identities are tested where they are defined. The tokens are literal px at n = 13, not `calc()` on a root variable: the lines are kept in the table, and a second scope can be generated when one is needed.
- **2026-12-15. A raw px in the chrome fails validate (U1).** The lint check `raw-px` scans every stylesheet under `src/` except `tokens.css`, and inline styles in `index.html` and `src/`. A length that is genuinely not the system's (the visually-hidden box, a type specimen of a built font) says so in a `raw px:` comment on its line. The condition of an `@media` rule is exempt, because `var()` is valid only in a property value (CSS Custom Properties Level 1, https://www.w3.org/TR/css-variables-1/#using-variables, checked 15 December 2026); a one-line rule's body is still scanned, and negative lengths count.
- **2026-12-15. Phosphor for every icon, vendored as files and painted as masks.** Kim's choice. Masks over `currentColor` keep the icon in the text colour with no inline SVG copies and no build step; the unprefixed `mask` shorthand is Baseline, available across browsers since December 2023 (MDN, https://developer.mozilla.org/en-US/docs/Web/CSS/mask, checked 15 December 2026). In forced colours an icon takes its parent's text colour (`forced-color-adjust: preserve-parent-color`, CSS Color Adjustment Level 1, https://www.w3.org/TR/css-color-adjust-1/#forced-color-adjust-prop, checked 15 December 2026), since the forced background would otherwise hide it. Only the icons in use are vendored.
- **2026-12-15. Nodes and handles are 24 px pointer targets in open space only.** A target reach of 12 px, tried after the 6 px points and the 4 px curves, meets WCAG 2.5.8 without taking a click from a nearer point or from the curve under the pointer, which Option-drag on a curve depends on.
- **2026-12-15. Fixed content sizes are named too.** Thumbnails, scroll boxes, the wide report dialog, the rail and the pane start widths are not lines in n, but they live in the same table (with a = 0) so no rule types the number twice. The rail stays 48 px; the affine rail width (62 px) would move the narrow-window threshold in `layout.js` and is left for its own change.
- **2026-12-15. Rows a person clicks in a stack are a full control height.** The affine menu row (h − 2d_c, 18 px) would put stacked menu rows under the 24 px target, and the spacing exception of WCAG 2.5.8 does not hold for rows that touch. So menu rows, the Spacing pane's nudge buttons and the chat's example buttons are `--control-h` (26 px); segments, side by side in one row, keep `--segment-row`. The independent review of this PR caught it. (The Spacing pane's nudge buttons are gone since 2026-12-19: `docs/design/screen-layout.md`, the Metrics pane.)
- **2026-12-15. Shadows are the system's elevation, from one light.** The ⌘K palette and the report dialog take `--shadow-modal` and the narrow-window panes `--shadow-floating`: lighter and tighter than the old 40 to 48 px blurs, and cast downward, so a floating pane no longer throws a sideways shadow. The palette keeps its 560 px width as a fixed length (`--palette-w`).
- **2026-12-18. One type size in the chrome, Figma's, and a reading size for the chat.** Kim asked for a styling review because the chrome had too many font sizes (9, 11, 11.05, 13, 15, 16 and 18 px were on screen, and panes mixed 11 and 13 px in one form), then named Figma's UI as the shell's baseline. On the explore page (artifact "Stemma UI type: shell, chat and agent trace", round 1; picks in `artifacts/2026-12-18-stemma-ui-type-explore/feedback.round-1.json` in the project files) Kim picked Figma's panel and a chat that reads as one document. So every word in the chrome is `--text-ui` (n − 2, 11 px, on a 16 px line): rail, bars, panes, menus, fields and buttons, the Stemma name and the ⌘K field included. Section names are sentence case in weight 600, not tracked capitals; weight, not size, carries rank. The rail shows icons only, its words kept for assistive tech and as each button's title. The chat reads one step up, `--text-read` (n − 1, 12 px, on the 18 px body line): headings keep that size and take weight 600 (since 26 December 2026 they have sizes of their own, 15 to 11 px: [screen-layout.md](screen-layout.md)), blocks are half a line apart, your messages carry a rule and a "You" label instead of a tinted bubble, tables have rules between rows only, inline code is muted monospace with no box, and cards have the card edge instead of the accent ring. The geometry is unchanged and still comes from n = 13: text and lengths now have separate roots. `--text-small`, `--text-label`, `--text-kicker`, `--text-title` and both heading sizes are gone. The rail stays 48 px.
- **2026-12-22. Center controls on the whole track.** Balance the header, rail and pane heading rules with the same space on the opposite edge. This puts the square rail targets on the 24 px axis and the header controls on the 22 px axis. Give the brand the field text inset. Keep the inspector’s reading size but use the UI line inside its segments so the border fits the 18 px row. The guide’s Undo uses the same control metrics. WebKit substitutes an 18 px native minimum for single selects, so give those pickers the 26 px control height explicitly. Multi-row lists keep their own height.
