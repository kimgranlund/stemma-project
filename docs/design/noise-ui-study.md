# What Stemma's UI can learn from noise's design system

Status: study.
Purpose: Compares five parts of the noise project's UI design system with Stemma's and puts what moving each would cost to Kim as decision cards.

noise is Kim's music app, MIT licensed and Kim's own. It shares Stemma's habits: tokens for every length and colour, the ui-materials skill, and a chat agent that edits through one command bus. Its UI went through four design rounds, from 17 to 19 December 2026. This study reads noise at commit `255a03ea` (19 December 2026, with no tracked file changed) and Stemma at `origin/main` on 21 December 2026. Every noise path below is at that commit and lives in noise's own repository, not in this one.

The study read code only. It did not open either app in a browser: the ports this session may use host neither app, and starting a second server for each was outside the time this study had. Measured looks come later, with each card's first slice.

Browser support was checked on 21 December 2026, on MDN and, for `@scope`'s engine dates, in caniuse-lite 1.0.30001810:
- `@layer` is Baseline, widely available ([MDN @layer](https://developer.mozilla.org/en-US/docs/Web/CSS/@layer)).
- `light-dark()` is Baseline, widely available, across browsers since May 2024 ([MDN light-dark()](https://developer.mozilla.org/en-US/docs/Web/CSS/color_value/light-dark)).
- `@scope` is newly Baseline: Chrome 118 (October 2023) and Safari 17.4 (March 2024) had it, and Firefox 146 (9 December 2025) was the last engine to ship it, per caniuse-lite 1.0.30001810 ([MDN @scope](https://developer.mozilla.org/en-US/docs/Web/CSS/@scope)).

## 1. CSS layer order and `@scope`

**noise.**
- `noise/ui/ui.css` is the one stylesheet. Its first line declares the order `reset, tokens, base, components, patterns, modules, layouts, views, utilities`, so a later layer wins whatever its specificity.
- Each piece then sits in its own file inside its layer and an `@scope` on its root. Examples are `@scope (n-knob)` in `noise/ui/components/knob.css` and `@scope ([data-view="rail"])` in `noise/ui/views/rail.css`.
- Every selector is wrapped in `:where()`, so specificity stays zero and only the layer order decides.

**Stemma.**
- `src/app.css` is 836 lines with no layer and no scope. Tokens come from `src/tokens.css` and `src/colors.css`.
- The order is the source order plus specificity. The forced-colours block near the top of `src/app.css` wins today by specificity alone; the later forced-colours blocks win by coming after the rules they override (`src/app.css`, the comment above the first block).

**What moving would cost.**
- Layers alone take one `@layer` line and wrapping each section of `src/app.css` in its layer. The rules stay as they are.
- Scopes mean splitting `src/app.css` into files by area, which touches every rule. `.claude/rules/ui.md` (U1, U4, U5, U6) would have to follow the split, and so would the five tests that read `src/app.css` by name (`test/icons.test.js`, `test/splitCanvas.test.js`, `test/uiColors.test.js`, `test/uiGeometry.test.js`, `test/uiMaterial.test.js`). The `raw-px` and `raw-color` lint checks already walk every stylesheet under `src/`.

**Risks.**
- Unlayered CSS beats every layer. Stemma injects no stylesheet today; the unlayered sheets would be `src/tokens.css` and `src/colors.css`, which hold custom properties and `color-scheme`, none of whose properties a recipe sets.
- Layer order outranks specificity across layers. A rule in an earlier section that wins today by specificity, such as the forced-colours block, would lose to a later layer, so each section's place must be checked, not assumed.
- `@scope` is only newly Baseline. A browser without it drops the whole block, so a missed fallback leaves a pane unstyled.

**Decision card 1: how the chrome's CSS is ordered.**
- **A (recommended).** Declare a layer order in `src/app.css` and wrap its existing sections in their layers; no `@scope` and no file split yet. Cost: one PR touching one file, checked by the browser smokes in both themes and forced colours. Risk: medium; a rule that wins by specificity today can lose to a later layer, so every section's order is checked before and after.
- **B.** Layers plus a file per area under `@scope`, as noise does. Cost: a multi-PR rewrite of every rule, with the five tests that read `src/app.css` moved to the new files. Risk: high; older browsers lose whole panes, and every open UI thread conflicts with it.
- **C.** Keep source order. Cost: none. Risk: specificity fights keep growing as panes are added.

## 2. Panels generated from module descriptors

**noise.**
- "A panel is never hand-written": `renderPanel` in `noise/ui/modules/panel.mjs` (85 lines) builds every module's panel from its `module.json` (for example `noise/modules/clap/module.json`).
- A panel is a header, the params (each drawn by `noise/ui/patterns/param.mjs`), the input and output ports, and a remove button. `panelModel` is the pure part tests call.
- This works because every noise module has the same shape: numeric params with a unit, a range and a default, plus ports.

**Stemma.**
- Each rail panel is a hand-written Solid file under `src/ui/panels/`, listed in `src/ui/panels/index.js`, with the recipe in `src/ui/panels/INSTRUCTIONS.md`.
- The panels differ in kind: lists, tables, previews and forms. `masters.js` alone is 730 lines.
- Where Stemma has a descriptor, it already reads it. The treatments pane builds its parameter table from each treatment's JSON-schema `params` through `describe` (`src/ui/panels/treatments.js`, `src/treatments/fillLines.js`).

**What moving would cost.** Generating whole panes would need a schema able to describe a pane of rows, tables and previews. That is a UI language of its own, and a rewrite of fourteen panels.

**Risks.**
- The schema would grow until it is code.
- Panels that read the canvas and the session would lose their pure models, which the tests in `test/panels.test.js` rely on.

**Decision card 2: where panels come from.**
- **A (recommended).** Keep hand-written panels, and draw a field from its descriptor wherever one exists: treatment params today, an op's arguments in a later panel. One shared `paramRows(schema)` would replace each pane's own loop. Cost: one small PR when a second pane needs it. Risk: low.
- **B.** Describe every pane as data and generate it, as noise does. Cost: a pane schema and fourteen rewrites. Risk: high; the schema becomes a second UI language.
- **C.** No change. Cost: none. Risk: the next pane with params writes its own loop again.

## 3. Agent presence and lock marks

**noise.**
- **Addresses.** Every panel and param carries `data-address`, the same address the agent, a query and the chat log use (`noise/ui/modules/panel.mjs`).
- **Presence marks.** After a turn, `noise/ui/views/chat-drawer.mjs` sets `data-agent-mark` on every element whose address the turn changed and clears it from the rest.
  - `noise/ui/patterns/presence.css` draws a violet ring on a pseudo-element, in `--agent`, never the accent.
  - The ring fades over `--dur-agent-fade` once the turn ends, and does not fade under reduced motion.
- **Lock marks.** `syncLocks` in the same panel file marks a locked module or param with `data-locked`, and a screen reader hears it through `aria-description="locked"`.
  - `noise/ui/patterns/lock.css` prints a small padlock in the ink of the text beside it, hung outside the label so nothing reflows.
  - A lock is set through one command on the bus, by the agent, the CLI or a shared link (`noise/docs/decisions/0008-patch-generator.md`, `noise/ui/demo/presets.mjs`); the page itself has no control for it.

**Stemma.**
- `--agent` (`src/ui/uiColors.js`) marks what the agent drew or proposes on the canvas: ghosts, its selection and its note numbers (`src/app.css`).
- Nothing in the panes marks what a turn changed. Changes are listed after the fact in the Changes tab.
- There are no locks.
- Stemma already has the address noise's marks need: every node, path and glyph has a stable id (`n/Bold/p2/n14`).

**What moving would cost.**
- **Presence.** Pane rows would carry their id as `data-address`, and the chat would set the mark from the turn's undo step. That step names the glyphs a turn changed, with each one's before and after (`src/agent/commitTools.js`), so a glyph cell's mark is direct; a mark on a master, path or kerning row needs a diff of that before and after. The ring is a recipe in `src/app.css` in `--agent`.
- **Locks.** A lock is model data. It needs a field in the glyph's UFO lib (`com.stemma.*`), ops to set and clear it, and a check in the op registry that refuses an edit to a locked target. That makes it Deep: a shared contract and a format change.

**Risks.**
- A mark on a row that a redraw replaces is lost, so the mark must come from state, not from the DOM as noise sets it.
- noise's padlock is a hand-drawn SVG mask. Stemma's U2 rule needs Phosphor's lock icon instead.

**Decision card 3: marking what the agent did.**
- **A (recommended).** Presence marks now: pane rows and glyph cells carry their id, and a ring in `--agent` marks what the last turn changed, fading after it (not under reduced motion). Locks wait for a design doc of their own. Cost: one Standard PR in `src/ui/` with a browser smoke, glyph cells first and rows after. Risk: low.
- **B.** Presence marks and locks together. Cost: the presence PR plus a Deep slice for the lock field, ops and refusal. Risk: medium; it reopens how the agent edits (SD3).
- **C.** Neither; the Changes tab stays the record. Cost: none. Risk: a designer cannot see in the panes what a turn touched.

## 4. The material and theme switch

**noise.**
- `noise/ui/tokens/materials.css` defines three materials, `flat`, `physical` and `outline`, chosen by `data-material` on any ancestor.
- Light and dark are chosen by `data-theme` on `<html>`; the palette inputs use `light-dark()`.
- `noise/ui/views/look.mjs` keeps the chosen look in `localStorage` (`noise.look.v1`) and keeps only what was chosen, so an unset theme follows the system's. The page reads the key before the first paint.

**Stemma.**
- One material, Flat, which turns to line under `prefers-contrast: more` and forced colours. Kim decided this on 15 December 2026 (`docs/design/ui-materials.md`).
- The theme follows the OS only (`docs/design/ui-colors.md`). The generated `src/colors.css` already has forcing classes for every mode (`.light`, `.dark` and their `.contrast-more` twins), and its media rules apply only under `:not(.light):not(.dark)`. What follows media only is the rest: the re-pointing in `src/tokens.css` and the elevation shadows. The appended Display P3 patch needs no change: it never applies under a forcing class, and the two-class rules outrank the P3 `.dark` rule it corrects.

**What moving would cost.**
- **A theme choice** sets `.light` or `.dark` on the root, which the colour file already obeys. The work is the rest: the re-pointing in `src/tokens.css` is media only (written by `colorsCss()` in `src/ui/uiColors.js`; `scripts/build-tokens.mjs` only joins it in), the elevation shadows follow media, and `cascade()` in `src/ui/uiColors.js` treats a forcing class as never set, so the contrast checks would need to resolve it.
- **A material choice** reopens the Flat decision of 15 December 2026.

**Risks.**
- Under a forced `.dark`, the `prefers-contrast: more` rules stop matching unless script also sets `.contrast-more`, so the choice must read the OS's contrast and set both classes.

**Decision card 4: choosing a look.**
- **A (recommended).** A light, dark or system choice in the File menu, kept in `localStorage` and read before the first paint, as noise's `look.mjs` does. Flat stays the only material. Cost: a Standard PR in `colorsCss()` and `cascade()` in `src/ui/uiColors.js` and `tokensCss()` in `src/ui/uiGeometry.js` (the shadows), with the contrast checks run under each forced class. Risk: medium; the higher-contrast twin must follow the OS under a forced mode.
- **B.** Theme choice plus a material choice (Flat, line, maybe a physical one). Cost: A plus a new parts table per material. Risk: high; it reopens the 15 December decision, and the canvas's marks were tuned for Flat.
- **C.** Keep following the OS. Cost: none. Risk: a designer cannot check a glyph on the other ground without changing the OS.

## 5. The rail and the chat drawer

**noise.**
- **Rail.** `noise/ui/views/rail.mjs` puts ten icons in three labelled groups (`role="group"`). Each icon's name shows when it is pointed at or focused (`noise/ui/views/rail-tip.mjs`). One pane is open at a time, kept in `localStorage`, and Escape closes a pane floating over the rack.
- **Chat drawer.** `noise/ui/views/chat-drawer.mjs` has chat, changes and problems tabs, keyboard tabs as the WAI-ARIA APG pattern says, and a resize handle that works from the keyboard.
- **Pane fit.** `noise/ui/views/shell-model.mjs` is a pure function, `paneFit`, that gives the pane one of three fits:
  - **full:** beside the rack;
  - **slim:** beside it, both a little narrower;
  - **float:** over the rack.

  `openWidth` gives way to an open pane, and a width the person dragged is never changed to make room.

**Stemma.**
- The same shape, built up in `docs/design/screen-layout.md`:
  - a rail of seven items (18 December 2026);
  - a right pane with Chat, Decisions, Changes and Problems tabs;
  - both panes resizable by keyboard.
- Below 1048 px (12 December 2026) the left pane floats and the right pane folds behind an Agent button (`src/ui/layout.js`).
- Stemma has two fits, beside and float; there is no slim step. Its rail is one ungrouped column.

**What moving would cost.**
- A pure fit function with a slim step is a small change to `src/ui/layout.js`. noise's `paneFit` is a model, not a straight copy: it uses fixed pane widths and rack units and imports `DRAWER` from `chat-model.mjs`, while Stemma's left pane is dragged between 160 and 360 px (`PANES.left` in `src/ui/layout.js`).
- Rail groups are markup and one recipe.

**Risks.**
- The fit thresholds need measuring in Stemma's own window, not taken from noise's rack, and a slim step must not go under the left pane's 160 px floor.

**Decision card 5: the rail and the right pane.**
- **A (recommended).** Write a pure fit function in `src/ui/layout.js` on the model of noise's `paneFit`, with a slim step between beside and float, amending the 1048 px decision of 12 December 2026 in `docs/design/screen-layout.md`, and group the rail (glyph work, font-wide work, find). Cost: one Standard PR with the layout smoke measured at three widths. Risk: low.
- **B.** Copy noise's rail and drawer whole. Cost: a rewrite of what Stemma already has, onto noise's runtime. Risk: high; it replaces settled, tested behaviour for little gain.
- **C.** Keep the layout as it is. Cost: none. Risk: just above 1048 px the canvas stays squeezed between two full panes; the width where that stops is unmeasured.

## Copying code from noise

Kim allowed copying code from noise on 21 December 2026. Each copied file opens with a comment that names its source, for example `// Copied from noise ui/views/shell-model.mjs at 255a03ea (MIT, Kim Granlund)`. The copy is then fitted to Stemma's rules: tokens, Phosphor icons and the layering lint. Kim owns both projects, so the MIT notice need not travel with a copy; the comment keeps the source findable.

## Decisions

- **2026-12-21. Kim took option A on all five cards.**
  - **Card 1:** a layer order in `src/app.css`, with no `@scope` and no file split.
  - **Card 2:** hand-written panels stay. A shared `paramRows(schema)` comes when a second pane needs it, so no work now.
  - **Card 3:** presence marks in `--agent`, glyph cells first. Locks wait for a design doc of their own.
  - **Card 4:** a light, dark or system choice, kept in `localStorage`. Flat stays the only material.
  - **Card 5:** a pure pane-fit function with a slim step, and a grouped rail. It amends the 1048 px decision of 12 December 2026 in `docs/design/screen-layout.md`.

  Card 1 goes first, because cards 3 and 5 restyle `src/app.css` on top of its layers. Card 4 runs beside it, in the colour and geometry builders. Each card's own decision is dated in its home doc when it lands.
- **2026-12-21. Study all five, copy with a note.** Kim asked for a study of all five parts of noise's UI system: layers and scope, descriptor panels, presence and lock marks, the material and theme switch, and the rail and drawer. Kim also allowed code to be copied from noise when each copied file names its source path and commit. The five cards above are open until Kim answers them; this study changes no code.
