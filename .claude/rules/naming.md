---
paths:
  - "src/ops/**"
  - "src/vocab/**"
  - "src/tools/**"
  - "src/agent/**"
  - "src/ui/**"
  - "src/skills/**"
  - "src/treatments/**"
---

# Naming and language (N)

A name says what a designer would say in Glyphs, says it the same way everywhere, and means one thing. `src/vocab/schemes/` is the dictionary.

- **N1, blocker.** Words a person sees (UI labels, op summaries, errors, CLI help) are Glyphs terms. UFO terms appear only as `altLabel` or `exactMatch`, and inside `src/store/` and `src/formats/`. Good: prefLabel "smooth node", exactMatch `ufo:smooth=yes`. Bad: "contour", "offcurve", "glif" in a label. *Check:* `glossary`.
- **N2, major.** Op names are camelCase verbNoun, with the verb from one list: add, insert, delete, move, set, convert, split, join, close, open, reverse, align, balance, round, attach, detach, bake, create, rename, restore, decompose, remove (overlap only), correct, connect, reshape, line, curve, tag, nudge, tidy, transform. Good: `insertNode`, `nudgeNodes`. *Check:* `op-names` (its `VERBS` list is the home of this list).
- **N3, major.** One verb per meaning: `delete` takes out something the person made; `remove` is kept for Glyphs' Remove Overlap only.
- **N4, major.** Argument names come from the `S` schemas in `src/core/schema.js`: `id`/`ids` for points (the op name says which kind), `segment`/`segments`, `path`/`paths`, `glyph`/`glyphs`, `matrix`, `at`. An op adds names only for its own parameters. *Check:* `arg-names`.
- **N5, major.** Each model tool has one CLI command, the same word (read in any case). Aliases are declared once and printed by `help`. *Check:* `cli-parity`, and `test/toolFamilies.test.js` once the session split lands.
- **N6, major.** No two exported functions in `src/` share a name. *Check:* `unique-exports`.
- **N7, minor.** Code ids are camelCase (ops, treatments, tools, arguments). Vocabulary concepts are stored as `scheme:kebab-id` (`treatment:ink-trap`) with their camelCase `code` (`inkTrap`) beside it; code uses the code name, stored data the id. *Check:* `validate-vocab` (`idProblems`). Names that become file names (skills, projects) are kebab-case.
- **N8, minor.** A comment that lists names (tools, ops, files) lists all of them, or says it lists examples.
- A renamed public name (op, argument, tool) keeps the old name as an alias for one release, and each use returns a `renamed` warning naming the new spelling.
- Unknown words are queued (`s.words.add`), never guessed.
