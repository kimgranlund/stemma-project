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

## Facts

One line each: the date it was learned, the fact, and its source. At most 30 (`scripts/build-indexes.mjs` checks the form); a fact that constrains future work belongs in a decision or a rule instead, and one that stops being true is deleted.

- **2026-12-17.** Pull requests are opened under Kim's login, so asking Kim to review one fails (an author cannot review their own PR); assign Kim instead ([PR 500](https://github.com/kimgranlund/stemma-project/pull/500), [GitHub docs](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/about-pull-request-reviews), checked 2026-12-17).
- **2026-12-17.** Fable's quota resets on Tuesday 23 December 2026. Until then Kim chose Sonnet at high effort as a stand-in reviewer, but `pr-guard` counts only a `Fable review:` line from a real Fable review, so Standard and Deep PRs wait ([PR 500](https://github.com/kimgranlund/stemma-project/pull/500)).
- **2026-12-17.** The cloud environment needs Full network (or registry.npmjs.org, cdn.playwright.dev, playwright.download.prss.microsoft.com, cdn.jsdelivr.net and apt's mirrors), Node 22.18 or later, and the secret `STEMMA_ANTHROPIC_API_KEY` for runtime work only ([PR 500](https://github.com/kimgranlund/stemma-project/pull/500)).
- **2026-12-17.** The first Claude project's plans per issue (such as the approved plan for #461), lettering runs and status page builder are in the archive `stemma-project-files.tar.gz`, not in the repo; nothing in it is needed to build or check ([PR 500](https://github.com/kimgranlund/stemma-project/pull/500)).
