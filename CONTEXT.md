# Stemma context

Where each kind of knowledge is defined, so it is written once and linked from everywhere else, and the short operating facts that belong to no file. Folder domains are in each key folder's own `CONTEXT.md`, linked from its `INDEX.md`.

| Kind | Its one home |
|---|---|
| Purpose and architecture principles | [docs/INTENT.md](docs/INTENT.md), one id per principle |
| Kim's settled decisions | the table in [docs/INDEX.md](docs/INDEX.md) |
| A design decision and its reason | the dated Decisions section of its doc in `docs/design/` |
| A rule for the code | its file in `.claude/rules/`; reasons and history in [docs/design/code-rubric.md](docs/design/code-rubric.md) |
| A designer word (glyph, node, treatment) | its scheme in `src/vocab/schemes/`, checked by `scripts/validate-vocab.mjs` |
| A word the code uses about itself | [docs/glossary.md](docs/glossary.md), checked by the `terms` lint check |
| A recipe for a folder's usual change | that folder's `INSTRUCTIONS.md` |
| What is open | GitHub issues and pull requests |
| A short operating fact | the Facts list below |
| How threads in the Claude project work together (lanes, models, keys, asking Kim) | [INSTRUCTIONS.md](INSTRUCTIONS.md), a copy of the project's instructions |

## Facts

One line each: the date it was learned, the fact, and its source. At most 30 (`scripts/build-indexes.mjs` checks the form); a fact that constrains future work belongs in a decision or a rule instead, and one that stops being true is deleted.

- **2026-12-17.** Pull requests are opened under Kim's login, so asking Kim to review one fails; assign Kim instead (the API's answer on [PR 504](https://github.com/kimgranlund/stemma-project/pull/504): "Review cannot be requested from pull request author.", [REST docs](https://docs.github.com/rest/pulls/review-requests#request-reviewers-for-a-pull-request), checked 2026-12-17).
- **2026-12-17.** The cloud environment needs Full network (or registry.npmjs.org, cdn.playwright.dev, playwright.download.prss.microsoft.com, cdn.jsdelivr.net and apt's mirrors), Node 22.18 or later, the Playwright libraries that the head of affine-ui's cloud setup script installs, and the secret `STEMMA_ANTHROPIC_API_KEY` for runtime work only ([PR 500](https://github.com/kimgranlund/stemma-project/pull/500)).
- **2026-12-17.** The first Claude project's plans per issue (such as the approved plan for #461), lettering runs and status page builder are in the archive `stemma-project-files.tar.gz`, not in the repo; nothing in it is needed to build or check ([PR 500](https://github.com/kimgranlund/stemma-project/pull/500)).
- **2026-12-17.** Lessons about the CLI, the doors, replay or the command language that would help other apps go as a comment on the app-as-cli field-notes log, [nonoun-work issue 194](https://github.com/kimgranlund/nonoun-work/issues/194) (date, what happened, the skill part, the evidence); a gap the skill misses gets its own issue there. The decision itself still lands here, in its design doc.
- **2026-12-18.** A frame budget median in `test/budget.test.js` swings by more than 1 ms between runs in a cloud container when a hot loop allocates (a spread into `Math.min`, `Math.hypot`); the live inline went from 2.5 to 4.1 ms down to a steady 2.3 to 2.5 ms once those were removed (issue #461, slice 2b, ten runs each).
- **2026-12-18.** `npm run check` with fuzz runs going on the same machine timed out `polygonsCross is near-linear` (`test/geometry.test.js`, 1.97 ms against its cap); it passed alone and in CI. Rerun only that test before treating it as a failure (#542).
- **2026-12-18.** `tune` refuses params that leave a placement undrawn in any master (a step past the 120-line cap, no wider than the weight, or wider than the shape), so a test of a placed but undrawn treatment sets the params on the layer directly (`test/referenceTool.test.js`, [PR 551](https://github.com/kimgranlund/stemma-project/pull/551)).
- **2026-12-19.** The browser smokes `require('playwright')` from the repo, whose pinned version does not find the cloud image's Chromium; launch with `executablePath: '/opt/pw-browsers/chromium'` (for example a `node -r` preload that wraps `chromium.launch`), and expect every smoke on a local `scripts/serve.mjs` to report a favicon.ico 404 as a page error, on main too ([PR 566](https://github.com/kimgranlund/stemma-project/pull/566) to [PR 575](https://github.com/kimgranlund/stemma-project/pull/575)).
- **2026-12-19.** Solid 2's delegated `onClick` does not fire on an element rendered outside the panel's render root, such as a button put in a pane or section header through `ctx.head.actions`; such a button takes a native listener with the panel's AbortSignal (Components' Back, [PR 566](https://github.com/kimgranlund/stemma-project/pull/566)).
- **2026-12-22.** On this Mac, Node 22.24 matched both PNG fixtures byte for byte, and with Node 24.22 (`/usr/local/bin/node`) and the `TMPDIR` below the whole unit suite passes. Homebrew Node 26.13 encoded different bytes for the same decoded pixels (`test/referenceStrokes.test.js`, `test/referenceTool.test.js`, local comparison). Set `TMPDIR="$(realpath "$TMPDIR")"` for [the registry test](https://github.com/kimgranlund/stemma-project/blob/ac5fa25/test/registries.test.js#L68-L84) so the copied builder's entry check sees the same path in argv and its module URL (`/private/var` versus `/var`, local rerun).
- **2026-12-22.** A fresh chat card must see an open proposal before the commit to bind its Undo to the right step. Register the proposal with a refresh before replaying a decision ([card tracker](https://github.com/kimgranlund/stemma-project/blob/93c16771812f17d6e15a0bf77803ed68ad913b97/src/ui/decisions.js#L49-L99), [guide replay](design-system/review.js)).
- **2026-12-22.** Chat and Decisions share the primary button height but inherit different text sizes. Compare each in its own host ([chat styles](https://github.com/kimgranlund/stemma-project/blob/0e9cc05f57eb2a286d22f1ec487ac7ba7f5762f1/src/app.css#L300-L307), [guide measurements](design-system/host-check.mjs)).
- **2026-12-22.** Clearing a Y coordinate and pressing Tab restores the previous value in Selection and commits zero in pinned Info. Typing zero works in both ([Selection](https://github.com/kimgranlund/stemma-project/blob/934411d4851119f609a55b8d893796eb3cc312dc/src/ui/inspector.js#L79-L112), [Info](https://github.com/kimgranlund/stemma-project/blob/934411d4851119f609a55b8d893796eb3cc312dc/src/ui/infoPanel.js#L93-L106), [comparison](design-system/coordinate-check.mjs)).
- **2026-12-22.** A static editor preview omits the guide. The separate review command builds from committed HEAD, checks two links in both browsers and serves the matching file set under its Git revision ([preview builder](https://github.com/kimgranlund/stemma-project/blob/a0120bf968addd68cd733784c8851b46f8937eca/scripts/build-preview.mjs#L62-L113), [guide check](design-system/verify.mjs)).
