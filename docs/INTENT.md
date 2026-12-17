# Intent

Stemma is an agentic type design editor, modelled on Glyphs, that runs in the browser as an installable app and works offline. The designer brings intent; the agent and the canvas carry it out through the same operations, so every edit can be explained, undone and replayed.

Reviewers check every pull request against these principles and against the settled decisions in [INDEX.md](INDEX.md). Each principle has one id and links to where it is held; the detail lives there, not here. A principle changes only with Kim's approval, recorded as a dated entry under Decisions below.

## Principles

- **P-001. One operation kernel.** Every edit is `{ op, args }` data applied through one registry, whether it comes from the canvas, the agent, the CLI or a worker. Held by `src/kernel/` and `src/core/registry.js`; rules in `.claude/rules/asymmetry.md`.
- **P-002. Only operations change geometry.** Measures, treatments, font jobs and intent compile down to L0 operations (the tiers in [glossary.md](glossary.md)). Held by `.claude/rules/layering.md`.
- **P-003. Every tool has a command line spelling,** so a chat transcript replays as a script. Design: `docs/design/app-as-cli.md`; held by `src/tools/`.
- **P-004. Address things by stable id or selector,** never by name or point index. Held by `.claude/rules/ids.md` and `src/select/`.
- **P-005. The main thread stays inside the 4 ms frame budget.** It owns the model, history and SVG rendering; workers get typed-array snapshots and send back steps keyed by id. Held by `.claude/rules/workers.md` and `test/budget.test.js`.
- **P-006. SVG is the live rendering surface** for both the chrome and glyph shapes. Held by `src/canvas/`.
- **P-007. Offline from v1.** Fonts are stored in the Origin Private File System, in a `.stemma` project folder. Design: `docs/design/stemma-project-folder.md`; held by `src/store/`.
- **P-008. Vocabulary is runtime data.** Designer words are SKOS-style schemes, Glyphs terms first with UFO names as alternative labels, English labels structured for more languages; an unknown word is queued, never guessed. Design: `docs/design/lexicon-taxonomy-ontology.md`; held by `src/vocab/`.
- **P-009. Kim's settled decisions hold** until Kim reopens one (SD1 to SD9 in [INDEX.md](INDEX.md)).
- **P-010. No build step and no runtime dependency** without Kim's approval; Node 22 or later. Held by `package.json` and the `deps` lint check.
- **P-011. Agent behaviour is proven by geometry,** not by the text of its calls: new agent-facing behaviour gets a case in `evals/geometric.json`.
- **P-012. Claims cite sources.** A claim about Glyphs, UFO, OpenType or a browser API cites its source with the date checked.

## Decisions

- **2026-12-17. Stemma's intent gets one home with ids (Kim's choice of option A in the project chat, 17 December 2026).** The principles were spread over the project description, `AGENTS.md` and the design docs, so a reviewer had no single list to check a pull request against. This file collects them, drawn from the project's architecture rules and settled decisions, and links to where each is held instead of restating it.
