---
paths:
  - "src/ops/**"
  - "src/agent/**"
  - "src/tools/**"
  - "src/canvas/**"
  - "src/ui/panels/**"
  - "src/store/**"
  - "src/formats/**"
  - "src/core/registry.js"
---

# Asymmetry and consistency (S)

What can be done can be undone, read back, and reached the same way from the canvas, the CLI and the agent. Mirror jobs have mirror names and shapes.

- **S1, blocker.** An op whose `effects.structural` is true has `masters: 'all'`: structural edits always run in every master. Moves stay in the current master unless the person opts in. *Check:* `op-effects`.
- **S2, major.** Every op that adds, inserts, creates or attaches names its `inverse`, and the pair uses the same argument names. Good: `attachTreatment` / `detachTreatment`. *Check:* `op-pairs`.
- **S3, major.** Each file format has a reader and a writer with mirror names (`readX` / `writeX`; `parseX` / `writeX` for a syntax in `formats/` or `openstep.js`) and a round-trip test. Good: `readGlyphs` / `writeGlyphs`. *Check:* `test/roundTrip.test.js`, one row per format; a new format adds its row.
- **S4, major.** One act, one session method: the CLI command, the model tool and the canvas gesture all call it. Good: `session.tools.edit`, reached by the CLI `edit`, the model's `edit` and drags through `canvas.commitSteps`. *Check:* `test/script.test.js` runs the same steps as a gesture and as the agent's `edit` and requires the same font, the same undo history and replayable script lines.
- **S5, major.** Result shapes match across tools: an id list is `ids`, a created list is `created`, a warning is `{ code, message, ids }`. The answers of `edit` and an accept, and of the tools that pass them on, give a warning as text, `code: message`; an open proposal's `warnings` keep the structured form.
- **S6, minor.** Sibling folders are organised the same way: if one domain folder's entry is `index.js`, they all are.
