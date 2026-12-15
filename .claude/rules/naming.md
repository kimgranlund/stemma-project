---
paths:
  - "src/**"
  - "src/agent/**"
  - "src/ui/**"
  - "src/skills/**"
  - "src/treatments/**"
---

# Naming and language (N)

A name says what a designer would say in Glyphs, says it the same way everywhere, and means one thing. `src/vocab/schemes/` is the dictionary.

- **N1, blocker.** Words a person sees (UI labels, op summaries, errors, CLI help) are Glyphs terms. UFO terms appear only as `altLabel` or `exactMatch`, and inside `src/store/` and `src/formats/`. Good: prefLabel "smooth node", exactMatch `ufo:smooth=yes`. Bad: "contour", "offcurve", "glif" in a label. *Check:* `glossary` (op summaries, vocabulary labels and definitions, and the string literals in `src/` outside `store/`, `formats/` and `vendor/`; ids and module paths are skipped).
- **N2, major.** Op names are camelCase verbNoun, with the verb from `VERBS` in `scripts/lint/checks.mjs` (the one home of the list). Good: `insertNode`, `nudgeNodes`. *Check:* `op-names` (its `VERBS` list is the home of this list).
- **N3, major.** One verb per meaning: `delete` takes out something the person made; `remove` is kept for Glyphs' Remove Overlap only.
- **N4, major.** Argument names come from the `S` schemas in `src/core/schema.js`: `id`/`ids` for points (the op name says which kind), `segment`/`segments`, `path`/`paths`, `glyph`/`glyphs`, `matrix`, `at`. An op adds names only for its own parameters. The glyph an op works on is `glyph`, never `name` (`renameGlyph { glyph, to }`); `name` labels a thing the op makes, such as an axis or an anchor. A renamed argument stays in the op's `formerArgs` for one release, so saved history and recordings replay with a `renamed` warning. *Check:* `arg-names`.
- **N5, major.** Each model tool has one CLI command, the same word (read in any case). Aliases are declared once and printed by `help`. *Check:* `cli-parity` and `test/toolFamilies.test.js`.
- **N6, major.** No two exported functions in `src/` share a name. *Check:* `unique-exports`.
- **N7, minor.** Code ids are camelCase (ops, treatments, tools, arguments). Vocabulary concepts are stored as `scheme:kebab-id` (`treatment:ink-trap`) with their camelCase `code` (`inkTrap`) beside it; code uses the code name, stored data the id. *Check:* `validate-vocab` (`idProblems`). Names that become file names (skills, projects) are kebab-case.
- **N8, minor.** A comment that lists names (tools, ops, files) lists all of them, or says it lists examples.
- **N9, major.** A word the code and its docs use about themselves has one meaning, written in `docs/glossary.md` with its home. A designer word (layer, part, operation, treatment) keeps its designer sense in code too; a second sense takes another word (tier, chrome part, tool table), and the old phrase is listed as retired. Code keys that cannot change (`layer` in `module.json` and `PARTS`) are aliases of their row. *Check:* `terms` (one row per term, no word in two rows, a designer word homed at its scheme, no retired phrase in `src/`, `scripts/`, `test/`, `docs/`, `evals/`, `gateway/`, `bin/`, `.claude/rules/` or the root entry files).
- A renamed public name (op, argument, tool) keeps the old name as an alias for one release, and each use returns a `renamed` warning naming the new spelling.
- Unknown words are queued (`s.words.add`), never guessed.
