---
paths:
  - "src/**/*.js"
---

# Stable ids and addressing (I)

Address things by stable id or by selector, never by name or point index. A name is a label that can change; an id cannot.

- **I1, blocker.** Everything stored (result sets, proposals, undo entries, the selection, the glyph in view) holds glyph, master, path and point ids. Names appear only at the edge: as input, resolved once, and as labels in output. Addresses keep their readable form (`n/Bold/p2/n14`) for input and output. Good: `src/agent/resultSets.js` keeps `{ glyphId, masterId, rest }` and prints addresses from the font as it is now.
- **I2, blocker.** A rename changes one field (`name`) and nothing that refers to the thing. Test: rename a glyph and a master, then every open set, proposal and history step still resolves. *Exception:* a component's `base` and kerning pairs and groups hold glyph names, as UFO and .glyphs store them, so `renameGlyph` rewrites them in the same step. *Check:* `test/ids.test.js` renames a glyph and a master and resolves a set, a proposal and the history.
- **I3, major.** No code reads a point by its index in `path.points` across an edit; indexes live only inside one op run. *Check:* `no-index-address` refuses `points[` in `src/agent/`, `src/ui/` and `src/canvas/`.
- **I4, major.** Every id kind has one prefix, one generator and one parser (`newId`, `parseAddress` in `src/core/`). Bad: building segment ids by hand in a measure. *Check:* `duplicates`.
- New glyphs get their id when the session opens a font or applies an edit (`ensureGlyphIds`), never inside an op, so ops stay deterministic and transcripts replay. No two glyphs of a font share an id: an op that takes a whole glyph record leaves out an id another glyph holds, and a font read with a repeat gets a new id for each glyph after the first (`loadProject`).
