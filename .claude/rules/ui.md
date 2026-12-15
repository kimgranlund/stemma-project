---
paths:
  - "src/**/*.css"
  - "index.html"
  - "src/ui/**"
  - "src/canvas/**"
  - "src/agent/chatPanel.js"
  - "src/vendor/phosphor/**"
---

# UI geometry, colour and icons (U)

The chrome's lengths are one system (`docs/design/ui-geometry.md`): every length a line in the root font size, one home in `src/ui/uiGeometry.js`, written out as `src/tokens.css`. Its colours are another (`docs/design/ui-colors.md`): roles of one generated colour system, named in `src/ui/uiColors.js`. Its chrome parts are painted in one material (`docs/design/ui-materials.md`), tokens in `src/ui/uiMaterial.js`, and its controls follow one recipe each (`docs/design/ui-components.md`).

- **U1, major.** A length in the chrome is a token: `var(--control-h)`, `var(--inset)`, `var(--radius)`, never a number of px. A new length goes in the table in `src/ui/uiGeometry.js` as a line `a·n + b` (a fixed content size has a = 0), then `node scripts/build-tokens.mjs`. A length that is not the system's says why in a `raw px:` comment on its line. Good: `.segmented button { min-block-size: var(--segment-row); }`. Bad: `padding: 3px 10px`. *Check:* `raw-px` (stylesheets under `src/` but `tokens.css`, and inline styles in `index.html` and `src/`), and `build-tokens.mjs --check` (fresh, and the identities hold).
- **U2, major.** An icon is a Phosphor icon: `<span class="icon icon-<name>" aria-hidden="true">`, its SVG copied as is into `src/vendor/phosphor/` and its `.icon-<name>` rule in the Icons section of `src/app.css`. No Unicode glyphs or hand-drawn SVGs as icons. *Check:* `test/icons.test.js`.
- **U3, minor.** Something that hosts controls (a menu, a segmented control, a floating bar) pads `--frame-pad` and rounds `calc(var(--radius) + var(--frame-pad))`, or `--radius-frame` with `--radius-row` rows, so the corners stay concentric. Text inside a control, a menu row, a list row or a table's edge starts at `--text-edge`.
- **U4, major.** A colour in the chrome or on the canvas is a token: `var(--panel)`, `var(--selection)`, never a hex, a colour function or a named colour. The tokens are roles of the generated colour system (`src/colors.css`, made by the ui-colors skill from `src/ui/colors.request.json`, never edited by hand) named in `src/ui/uiColors.js`; a new colour is a new row there, then `node scripts/build-tokens.mjs`. A pair a person must tell apart goes in `PAIRS` with its APCA floor. Good: `.marquee { stroke: var(--selection); }`. Bad: `color: #fff`. *Check:* `raw-color`, `build-colors.mjs --check` (unedited, fresh against its request, every pair at its floor in every mode) and `test/uiColors.test.js`.
- **U5, major.** A chrome part (a pane, a field, a control, a card, an overlay) is painted with the material tokens of `src/ui/uiMaterial.js` (`--ground-face`, `--field-edge`, `--overlay-shadow-floating`…), never with a colour token or a shadow of its own, and it is listed in `PARTS` with its material layer, relief and face. A material never changes a length: an edge is the border the part already has, or an inset ring. *Check:* `test/uiMaterial.test.js`.
- **U6, major.** A control shows every state it can be in (hover, held, focus, disabled, on) and works by the keyboard as its WAI-ARIA APG pattern says (`docs/design/ui-components.md`). A control is a native element styled by its recipe in `src/app.css`, painted with its component tokens (`--button-face`…) that fall back to the material's; a variant sets tokens and never repeats a state rule. A group of toggle buttons is a `<ui-segmented>`, a menu a `<ui-menu-button>` (`src/ui/controls.js`). *Check:* `test/controls.test.js`, `scripts/controls-smoke.cjs`, and `STATES` in `build-colors.mjs --check`.
