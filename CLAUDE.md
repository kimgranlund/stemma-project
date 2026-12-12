# Stemma

An agentic type design editor, modelled on Glyphs, that runs in the browser. Every edit is `{ op, args }` data applied through one operation registry, whether it comes from the canvas, the agent, the CLI or a worker. Things are addressed by stable id (`n/Bold/p2/n14`), never by point index. No build step and no runtime dependencies beyond those Kim approved; Node 22 or later.

## Before you change anything

1. Read the `INDEX.md` of the folder you are about to work in (the routes below). It says what each file is, what to read first, and, where a folder has one, points to its `INSTRUCTIONS.md` with the recipe for its usual change.
2. Read the design doc the index names in `docs/design/`. Decisions there are dated; add yours to its Decisions section in the same PR.
3. Run `npm run check` before you push. `npm run validate` alone takes about a second.

## Routes

| Folder | What lives there | Read first |
|---|---|---|
| `src/` | The app: the model, the ops, measures, treatments, the agent, the canvas, the store and export | [src/INDEX.md](src/INDEX.md) |
| `docs/` | Design docs, one per area, each with dated decisions | [docs/INDEX.md](docs/INDEX.md) |
| `evals/` | Geometric eval cases and the agent request sets | [evals/INDEX.md](evals/INDEX.md) |
| `gateway/` | The local model gateway: system prompt, config, replay | [gateway/INDEX.md](gateway/INDEX.md) |
| `scripts/` | The dev server, validators, lint, builders and browser smokes | [scripts/INDEX.md](scripts/INDEX.md) |
| `test/` | Unit tests (node:test), one file per area, and fixtures | [test/INDEX.md](test/INDEX.md) |

## Commands

```sh
npm start              # http://localhost:5173 (npm start -- --replay gateway/replay needs no key)
npm test               # unit tests
npm run validate       # vocabulary, skills, entry files, lint and types; only violations newer than scripts/lint/baseline.json fail
npm run eval           # geometric eval cases
npm run check          # everything that needs no key
```

## Rules that hold everywhere

- Only L0 ops change geometry. Measures (L1), treatments (L2), font jobs (L3) and intent (L4) compile down to them.
- Every tool has a CLI spelling, so a chat transcript replays as a script.
- The UI uses Glyphs terms, with UFO names as alt labels. Unknown words are queued, never guessed.
- New agent-facing behaviour gets a case in `evals/geometric.json` that checks geometry, not call text.
- Claims about Glyphs, UFO, OpenType or browser APIs cite a source with the date checked.
- Work on a branch and open a PR for Kim; never push to main.

The code rubric, one file per group, is in `.claude/rules/`; each loads for the files it covers. The reasons and history are in [docs/design/code-rubric.md](docs/design/code-rubric.md).
