---
paths:
  - "src/**/*.css"
  - "index.html"
  - "src/ui/**"
  - "src/canvas/**"
  - "src/agent/chatPanel.js"
  - "src/vendor/phosphor/**"
---

# UI geometry and icons (U)

The chrome's lengths are one system (`docs/design/ui-geometry.md`): every length a line in the root font size, one home in `src/ui/uiGeometry.js`, written out as `src/tokens.css`.

- **U1, major.** A length in the chrome is a token: `var(--control-h)`, `var(--inset)`, `var(--radius)`, never a number of px. A new length goes in the table in `src/ui/uiGeometry.js` as a line `a·n + b` (a fixed content size has a = 0), then `node scripts/build-tokens.mjs`. A length that is not the system's says why in a `raw px:` comment on its line. Good: `.segmented button { min-block-size: var(--segment-row); }`. Bad: `padding: 3px 10px`. *Check:* `raw-px` (stylesheets under `src/` but `tokens.css`, and inline styles in `index.html` and `src/`), and `build-tokens.mjs --check` (fresh, and the identities hold).
- **U2, major.** An icon is a Phosphor icon: `<span class="icon icon-<name>" aria-hidden="true">`, its SVG copied as is into `src/vendor/phosphor/` and its `.icon-<name>` rule in the Icons section of `src/app.css`. No Unicode glyphs or hand-drawn SVGs as icons. *Check:* `test/icons.test.js`.
- **U3, minor.** Something that hosts controls (a menu, a segmented control, a floating bar) pads `--frame-pad` and rounds `calc(var(--radius) + var(--frame-pad))`, or `--radius-frame` with `--radius-row` rows, so the corners stay concentric. Text inside a control, a menu row, a list row or a table's edge starts at `--text-edge`.
