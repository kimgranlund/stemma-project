# Stemma design system

Run `npm start` and open [the guide](http://localhost:5173/design-system/). The local server serves the source links too. The static editor preview copies only the app and its replay, so it omits this guide. The guide is a development reference. Its editorial sizes and page layout apply here only.

## Find a decision

| Question | Live guide | Owner | Check |
|---|---|---|---|
| What changes before I accept? | [Proposal](index.html#proposal) | [Renderer](../src/canvas/render.js), [card](../src/ui/decisionCards.js), [panel](../src/ui/proposalsPanel.js) | Apply and undo, then compare Accept and Reject |
| What distinguishes my selection? | [Colour](index.html#colour) | [Roles and pairs](../src/ui/uiColors.js), [material](../src/ui/uiMaterial.js) | Filter for `--selection`, compare with `--agent` on the canvas, change theme |
| Why is a button taller than its text? | [Type and space](index.html#type) | [Geometry](../src/ui/uiGeometry.js), [type decision](../docs/design/ui-geometry.md) | Compare the measured lines with the slot and insets |
| What happens after a reply? | [Controls](index.html#controls) | [Presence](../src/ui/presence.js), [cell styles](../src/app.css) | Simulate an edit, end the reply, undo |
| What can carry into an identity? | [Origins](index.html#origins) | [Layout](../docs/design/screen-layout.md), [colour](../docs/design/ui-colors.md), [Noise study](../docs/design/noise-ui-study.md) | Check original scope before reusing a visual choice |

## How to extend the record

1. Find a dated decision and its scope. Follow the source to a working example and reproduce the state that matters. Keep the original evidence if a later change supersedes it.
2. Distinguish a recorded choice from an observation, a discrepancy or an open question. An example in the guide grants no approval. The menu label is an observed use of the name. An independent mark needs evidence of its own.
3. Use the editor implementation and read its values. Label simulated input. Keep each sample session disposable. Never open a project or write an editor preference here.
4. Check the corresponding product surface, the narrow page, the keyboard route and a relevant failure or reversal. Add a source link and a repeatable check.

The first pass covers a proposal on the web canvas, the chat and Decisions controls, and one simulated reply. The master switch and dialog are guide navigation. The example deliberately asks for review of a small edit, which the agent could normally apply directly. The command is a type sample. The guide makes no claims about compiled fonts, the shell, MCP, or identity assets outside the tracked editor.

## Checks

Run `node design-system/check.mjs` with the repo's Playwright and Chromium installed. It starts a loopback server on a free port with replay enabled. It exercises the sample, checks the guide against the editor and verifies local links. Run `npm run check` for the repository checks.
