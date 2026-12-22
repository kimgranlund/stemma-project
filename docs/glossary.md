# Engineering glossary

The words the code and its docs use about themselves, one meaning each. Designer words (glyph, layer, node, handle, treatment, operation) live in the vocabulary, `src/vocab/schemes/`, which the app loads at run time; a designer word appears here only to say that it keeps its designer sense in code too. This file is not loaded at run time, so the agent's resolver never reads an engineering word as a design term.

Each row has one meaning. **Aliases** are other spellings that mean the same thing, kept where code exposes them (a JSON key, a CSS custom property). **Retired** phrases are second senses that were renamed; `npm run validate` fails when one comes back (the `terms` lint check, rule N9). To add a word: add a row, with its home (a path that exists; several are comma-separated), and run `npm run validate`. A term that is also a label in `src/vocab/schemes/` must name that scheme as its home.

| Term | Meaning | Home | Aliases | Retired |
|---|---|---|---|---|
| layer | A glyph layer: one drawing of a glyph for one master; its kinds (master, intermediate, alternate, smart, color, background) are in `src/vocab/schemes/layerKind.json`. The designer's word; nothing else is a bare "layer". | `src/vocab/schemes/model.json` | | module layer; layer foundation; layer L0; layer L1; layer L2; layer L3; layer L4; higher layer; five layers; each layer imports; two layers need; one layer's code |
| part | An anatomy part of a letter (stem, bar, bowl, arch); a skeleton's named parts are these, drawn as strokes. The designer's word. | `src/vocab/schemes/anatomy.json` | | |
| operation | An L0 operation: the only code that changes geometry, applied as `{ op, args }` through the kernel's registry. | `src/vocab/schemes/operation.json` | op | |
| treatment | An L2 treatment: a named, parametric design move with a read-only `plan()` that compiles to operations, live until baked. | `src/vocab/schemes/treatment.json` | | |
| system spec | The values a font's letters are drawn from (stems, thin, overshoot, width factor, sidebearings, curve, terminal), set with `setSystem`. | `src/vocab/schemes/operation.json` | | |
| measure | An L1 measure: a read-only function of the model that selectors and checks read by name. | `src/measure/` | measurement | |
| font job | L3: one request run across many glyphs and masters (`apply`, `script`), often in a worker pool, still one undo step. | `docs/design/agent-tool-api.md` | | |
| intent | L4: a request in words that the agent turns into font jobs, treatments and operations. | `docs/design/agent-tool-api.md` | | |
| tier | A folder's rank in the import order (foundation, vendor, L0, L1, L2, L3, io, L4, ui, app); a folder imports only from its own tier or below. The architecture's L0 to L4 are tiers. | `src/*/module.json` | `layer` (the manifest key) | |
| surface | A deployment Stemma runs on (web, node, claude-code, mcp, webmcp): one manifest saying what it has, in the vocabulary of `capabilities.json`. | `src/surfaces/` | | tool surface; surface of the chrome; surfaces of the chrome; chrome's surfaces; each surface is painted; a surface is painted; agent surface; agent's surface |
| tool table | The tools every caller shares: the model's tool list and the CLI command table, one spelling per tool. | `src/tools/` | | |
| door | An outside entry to the one session (the MCP server, WebMCP, the `stemma` binary): a thin adapter that runs every call through `dispatch` under its caller kind. | `src/doors/`, `bin/` | | |
| caller | Who asks for an act (the canvas, the chat agent, the CLI, an MCP client, CI). The caller policy says, per caller and per act, whether it applies directly, proposes or is refused. | `src/core/policy.js` | caller kind | |
| proposal | A held edit waiting for a person to accept or reject it. The designer's word. | `src/vocab/schemes/model.json` | | |
| pane group | A rail pane made of several subpanes, stacked under headers or one tab at a time (`groupPanel`). | `src/ui/panels/group.js` | | |
| subpane | A panel shown inside a pane group; its id stays a pane id that opens the group there. | `src/ui/panels/group.js` | | |
| chrome part | A painted area of the app's chrome (a bar, a pane, a field, a card, a menu): one entry of `PARTS`, with its material layer, relief and face. | `src/ui/uiMaterial.js` | | |
| pane fit | How the window holds the left and right panes: full (beside the canvas at their widths), slim (beside it, each pane the person has not dragged at its slim width) or float (over the canvas, the right pane behind Agent); `paneFit`. | `src/ui/layout.js` | narrow (the float fit's class) | |
| presence mark | The ring in `--agent` round a glyph cell, or round the name in a glyph's row, that the agent's last answer changed: solid while the answer runs, dashed after it (`turnMarks`). | `src/ui/presence.js` | `data-agent-mark` (the cell's or the row's attribute) | |
| material layer | Where a chrome part sits for painting: base or overlay. Always written as the compound here; the ui-materials skill says bare "layer". | `src/ui/uiMaterial.js` | `layer` (the key in `PARTS`), `PartLayer` | |
| surface colour | A colour of the generated colour system's `surface` ramp, for the chrome's panes, bars and fields. Always written as the compound. | `src/colors.css` | `--colors-surface-*`, `surface` (the role in `src/ui/uiColors.js`) | |
| recipe | Never bare: say letter recipe, glyph recipe (accented letters from components, `recipes`), a control's CSS recipe, or an `INSTRUCTIONS.md` recipe. | `docs/glossary.md` | | |
| letter recipe | A letter written as parts at named positions and as relations to other letters (`{"like":"n","stems":3}` is an m). | `docs/design/lettering-seeds.md` | | |
| named value | A named height or width in the system spec (`barHeight=H*0.5`) that skeletons and parts use by name. | `docs/design/lettering-seeds.md` | | |
| skill | A chat skill: a short Markdown how-to the agent follows for a common request. The designer's word. | `src/vocab/schemes/model.json` | | |
