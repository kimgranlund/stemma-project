# Stemma model gateway

Status: spec.
Purpose: The local model gateway: how a chat turn flows, who owns the key, safety rules, and the live, replay and test modes.

> Exported from the live design doc: https://claude.ai/artifact/BLybMBWEArfK4Ne4SdkN1x

2026-12-11 · Kim Granlund

The chat agent now calls Claude through a local gateway that holds the API key, while every tool call runs in the page against the same session the canvas uses. It ports the stemma-prototype gateway (`editor/server.py`) to the browser app as runtime JS with no build step and no new dependencies.

## How a chat turn flows

The model call is the only network hop; the tools run in-process, so a chat edit and a canvas drag are the same registry operation.

1. The designer types in the Chat card. A line starting with `/` or `>` runs as a CLI command instead.
2. The page (`src/agent/chat.js`) posts the whole conversation, with the model and effort picked in the composer, to `POST /api/messages` on the local dev server.
3. The gateway (`gateway/gateway.mjs`) checks the conversation and the pick against its allow-list, adds the system prompt, tool list and request settings, and streams the Messages API answer back unchanged.
4. The page rebuilds each content block from the event stream (`src/agent/stream.js`), shows text as it arrives, and checks the stop reason before running anything.
5. Each `tool_use` block runs through `modelTools.dispatch` against the session, which validates the input, calls the session tool and returns a result or a teaching error.
6. All tool results go back in one user message and the loop repeats until the model answers without a tool call. Only then is the turn added to the chat history.
7. Every tool call is also logged as its CLI line, so `chat.script()` replays the transcript through `runCommand`.

## Who owns what

The page owns the conversation and the font; the gateway owns everything that costs money or reaches the network.

| Part | Owns | File |
|---|---|---|
| Page | The conversation (append-only), the tool loop, every tool call, the font and its undo history | `src/agent/chat.js`, `src/agent/chatPanel.js` |
| Tool table | The model tools, their JSON Schemas, effects and CLI spellings, built from the session tools and the operation registry | `src/tools/modelTools.js` |
| Gateway | The API key, the pinned endpoint, retries before the first byte, timeouts, request limits, replay and record | `gateway/gateway.mjs`, `gateway/upstream.mjs` |
| Config | Default model `claude-opus-5-6` and effort `medium`, the models and efforts the page may pick (`choices`), API version `2026-10-21`, betas, adaptive thinking with progress updates, server-side fallbacks, prompt caching, limits | `gateway/config.json` |
| Pickers | The model and effort menus in the composer, the pick kept in this browser's localStorage (`stemma.chat.pick`) | `src/agent/chatSettings.js` |
| System prompt | How the agent grounds words, selects before it changes, addresses by stable id and reports results | `gateway/system.md` |

The model sees `context`, `find`, `inspect`, `measure`, `edit`, `apply`, `check`, `commit`, `history` and `describe`. `edit`'s operation enum is the registry's names, so a new operation reaches the model with no extra code. `script` and `render` stay off the list until code mode and image rendering exist.

## Safety rules

The key never reaches the page, a log, a recording or the repository.

- **Key from two places only.** `ANTHROPIC_API_KEY`, and `ANTHROPIC_WORKSPACE_ID` for a key not scoped to a workspace, from the environment or the repo's `.env`. Each has one fallback name, `STEMMA_ANTHROPIC_API_KEY` and `STEMMA_ANTHROPIC_WORKSPACE_ID`, for a Claude Code cloud environment, which reserves `ANTHROPIC_API_KEY` and passes it on empty. The environment is read before `.env`, the standard name before the fallback, and an empty value counts as unset. `.env` is git-ignored and no other name is read.
- **Loopback only.** The dev server binds to 127.0.0.1 (it bound to every interface before) and answers only to Host `127.0.0.1:PORT` or `localhost:PORT`, which blocks DNS rebinding. A POST with any other Origin is refused, so another site open in the browser can't spend the key.
- **No dotfiles.** The static server never serves a path with a segment starting with `.` (`.env`, `.git`) or the `gateway/` folder.
- **The page sends only messages and a pick.** Roles are user and assistant, the first and last message are the user's, and blocks are limited to text, tool results, thinking, tool use and fallback, plus base64 images in user messages (see [images in the chat](chat-images.md)). The page may add `model` and `effort`, and the gateway refuses (400) any value not in `choices` in `gateway/config.json`, before anything reaches the API. System, tools and every other request setting come from the gateway. Requests are capped at 32 MB, 400 messages and 20 images (2 MB before images, 12 December 2026).
- **Pinned endpoint, no redirects.** `https://api.anthropic.com/v1/messages` is fixed in code, not config, and redirects are refused.
- **Retries only before the first byte.** 408, 429, 5xx and 529 are retried twice with backoff; once the stream starts, a failure ends it with an error event instead of repeating output.
- **Redacted errors.** Upstream error text has the key and workspace id replaced, and a 401 says only that the key was refused.
- **Nothing kept from a failed turn.** A refusal, a cut-off tool call, a stream error or Stop leaves the chat history as it was. Edits that tools already made stay in the font, each as its own undo step.

## Modes, tests and evals

The gateway runs live, replays recorded streams with no key, or records live streams for later replay.

| Mode | Command | Needs |
|---|---|---|
| Live | `npm start` | `ANTHROPIC_API_KEY` or `STEMMA_ANTHROPIC_API_KEY` |
| Replay | `npm start -- --replay gateway/replay` | Nothing; serves the `.sse` files in order |
| Record | `npm start -- --record gateway/recordings` | A key; saves each upstream stream (git-ignored) |
| Off | `npm start` with no key | Chat answers with how to add a key; `/` commands still work |

`gateway/replay/` holds the first live run from this repository, recorded on 11 December 2026 with `node scripts/chat-run.mjs --record`: 16 calls to `claude-opus-5-5` over four requests. Each file's first line says so. It replaced the two hand-written turns. The run, request by request:

1. "Add a point in the middle of the shoulder": the agent looked up the word, found no `shoulder` tag, read the arch's segments and saw a node already at the top of each side, so it asked which half. Nothing changed.
2. "The outer side, on the right half going down to the stem": one `insertNode` on s16 at arc 0.5, in both masters (12 to 13 nodes), one undo step labelled "Add a point in the middle of the outer shoulder, right half".
3. "Now add an ink trap where the shoulder joins the stem": it found two concave corners on the left stem in each master (n4, 31° in Light; n19, 139.4°) and asked which. Nothing changed.
4. "n19, with the default values": `find` with a set it named `$trap`, then `apply inkTrap $trap` as one live treatment in both masters, one undo step labelled "Ink trap where the outer shoulder joins the stem".

Every tool call ran through the registry dispatcher, no call returned an error, and the 16 CLI lines replay to the same font and history. The run found one bug: `find` with a name had no CLI spelling, so `apply inkTrap $trap` failed on replay. `find SELECTOR --as $name` now carries the name.

`node scripts/chat-run.mjs` runs requests headlessly through the same gateway and chat loop and prints the progress notes, each tool call as its CLI line, the reply and the undo steps; `--replay` and `--record` work as for the server.

- `test/gateway.test.js`: config checks, the upstream body, Host, Origin and dotfile refusals, retries, redaction, redirects, the key's fallback names, and the recorded four-request run over HTTP in replay mode, including that its transcript replays as a script.
- `test/chat.test.js`: the tool loop, append-only history (against a stand-in for the API's check on thinking signatures), recovery when the API refuses a thinking block, refusal, cut-off tool calls, malformed input repair, tool errors, pause_turn, stream errors and fallback echo.
- `test/modelTools.test.js`: the tool list matches the registry, inputs are validated, and every model call's CLI line replays to the same font.
- `evals/geometric.json`: four `model` cases run tool calls `{ tool, input }` through the same dispatcher and check the geometry, including the arc-length midpoint at (189, 449) in Light and the live run's named-set ink trap.

## Static previews

Main and every open pull request are published as browser previews on GitHub Pages: main at `https://kimgranlund.github.io/stemma-project/`, pull request N at `.../pr/N/`. A preview has no gateway and never a key. Its chat runs the gateway's replay mode in the page instead.

- **Build.** `scripts/build-preview.mjs` copies a tree's `index.html` and `src/` and the recordings in `gateway/replay/` (to `replay/`), writes `preview.json` (label, link, branch, commit, model, turn files) and adds two meta tags to `index.html`: `stemma-preview` names the manifest and `stemma-storage-scope` names the preview's storage folder. It copies regular files only, refusing symlinks, and fails if any output file holds something shaped like an Anthropic key (`sk-ant-`). Gateway code, `gateway/config.json`, dotfiles and tests are never copied.
- **In the page.** `src/preview.js` reads the meta tags. With them, `app.js` loads the manifest and hands the chat `replayTransport` (`src/agent/chat.js`), which serves the recorded streams in order whatever is typed, as `--replay` does. Like the gateway, each model call uses up one recording, even one that fails or is stopped, and an exhausted recording says to reload. The chat header shows the preview's label and commit and never asks `/api/status`. Without the meta tags (`npm start`) nothing changes.
- **Storage.** Every preview shares one origin, so each keeps its projects in its own OPFS folder, `previews/<scope>/` (`opfsRoot` in `src/store/fs.js`; the store worker gets the scope as `?scope=`). A pull request that changes the store format can't touch projects saved from main.
- **Workflow.** `.github/workflows/previews.yml` runs on a push to main, by hand, and after each pull request event: `.github/workflows/preview-request.yml` runs on `pull_request` with no permissions and does nothing, and `previews.yml` follows it through `workflow_run`, which runs from main. Each run rebuilds the whole site, main plus every open same-repository pull request, and deploys it with `actions/deploy-pages`, so a closed pull request drops off on the next run (its old comment stays, with a dead link). It runs from main and never runs a pull request's code: it extracts each head commit with `git archive` and copies files with main's build script. A pull request that fails to build is left out and told why in its comment; main and the other previews still deploy. It keeps one comment per pull request with the link and the commit shown.
- **Check.** `test/preview.test.js` covers the transport, the manifest, the storage folder and the build's refusals. `node scripts/preview-smoke.cjs DIR` serves a built preview from a sub-path in Chromium and plays all four recorded requests, checks the edits land, that no request goes to `/api/` and that a save stays in the preview's own folder.

Limits: a pull request branched before previews existed builds, but its page has no replay or storage scope until it is rebased on main. Pull requests from forks get no preview. Pages caches files for about ten minutes, so right after a push a preview can briefly serve the previous commit.

## Decisions

Made on 11 December 2026 for this first version, open to Kim's review in the pull request.

- **2026-12-11. Where the key lives: a local loopback gateway** in the dev server, as in stemma-prototype. Kim has not chosen yet. Only `gateway/` and `httpTransport` know about it, so a browser-held key or a hosted proxy would replace those two and leave the loop and tools alone.
- **2026-12-11. Raw HTTP, no SDK.** The repo takes no runtime dependencies without Kim's approval, so the gateway uses Node's built-in `fetch` and the page parses the event stream itself.
- **2026-12-11. The page runs the loop.** The tools need the live font, which lives in the page, so the gateway is stateless and holds no conversation.
- **Model and settings** follow the prototype's verified live run of 10 December 2026: `claude-opus-5-5`, API version `2026-10-21`, adaptive thinking shown as progress updates, effort `medium`, `fallbacks: "default"`. Prompt caching is on, with the tool list in a fixed order.
- **Fallback key names (11 December 2026).** The gateway also reads `STEMMA_ANTHROPIC_API_KEY` and `STEMMA_ANTHROPIC_WORKSPACE_ID`, because a Claude Code cloud environment passes `ANTHROPIC_API_KEY` on empty.
- **The replay is a real recording (11 December 2026).** The first live run replaced the hand-written turns, answering the open question of whether it should.
- **Previews on GitHub Pages, deployed by Actions (11 December 2026).** One Pages site holds main and every open pull request, rebuilt on each event. Pushing previews to a `gh-pages` branch was rejected: GitHub documents that commits pushed with the workflow's `GITHUB_TOKEN` do not trigger a Pages build, so it would need a personal token or rely on undocumented behaviour, and it needs `contents: write`. Pull request events reach the deploy through `workflow_run`, which runs from main, so the `github-pages` environment's default-branch rule accepts it and no pull request code runs with its token. Actions are pinned to commit SHAs.
- **No `pull_request_target` (11 December 2026).** The first version used it, and every run ended in startup_failure: since 2 December 2026 GitHub's default event policy blocks `pull_request_target` in public repositories unless an Actions event policy allows it. Allowing it would need a settings change and GitHub advises against it where `pull_request` works, so a permissionless `pull_request` workflow now triggers the deploy through `workflow_run`.
- **Effort can be set per gateway (11 December 2026).** `createGateway(cfg, { effort })` overrides the default `output_config.effort` in-process, for the eval runner's comparison. Since the pickers, a page's pick wins over it.
- **Each model call reports its usage (11 December 2026).** The chat emits a `usage` event per call, so a turn's cost is the sum of its rounds.
- **2026-12-22. The wording for the entry below, and two skills (#747).** `gateway/system.md` tells the chat to answer a request for better that names no change with one proposal, and to name the glyphs it adds for an accented letter; which thing is meant is still asked first.
  - **The condensed master's kerning:** in the run of 21 December the chat left out the last step of `make-condensed` and said the font had no kerning. The answer to its `addMaster` carried a count of 0 changed pairs, though the new master had just received one. An edit that changes no master's kerning now carries no count, the skill says what the count means and always runs the step, and it may call `kerning`.
  - **`harmonize-curves`** harmonizes when it is called, and names another fix in its report instead of stopping to ask.
  - `tune`'s description says it checks intermediate layers too (#727).
  - **The run** (`evals/runs/2026-12-22-chat-wording-medium.json`, medium effort, every case once): 119 of 120 passed, with no failed request, for $19.22. The five that failed on 21 December pass, each with its case, the prompt or its skill changed since. `unknown-flare` failed: asked for "a little flare", a word the vocabulary lacks, the chat drew one and said how it read the word, where it had asked in all 14 earlier recorded runs of the case. One run cannot say whether the wording did that. On `skill-harmonize-o` the chat harmonized as told and said the Light's curve came out lopsided, for one long handle it was not asked to change.
- **2026-12-22. What the chat does with a vague request, and with parts a glyph needs (Kim, #747).** Asked to make a glyph better with nothing named, it makes its best guess as a proposal the designer accepts or rejects: nothing changes unseen, and there is something to look at. Asked for an accented letter whose base or accent the font lacks, it may draw those too, and its answer names each glyph it added. The cases `vague-make-better` and `glyph-add-eacute` grade this. They land before the prompt's wording and its paid run, since CI grades a run record against the base branch's cases.
- **2026-12-21. The default model is Opus 5.6, and the picker adds Opus 5.6 and Sonnet 5.6 (Kim).** Kim chose the new default with a live eval run to check it; the run is recorded in `evals/runs/`. The 5.5 models stay on the list, so a browser that saved one keeps it (changing only the effort saves the model too, so such a browser stays on Opus 5.5 until Opus 5.6 is picked), and Haiku stays at 5.5, its newest version. A browser with nothing saved gets Opus 5.6. The request settings do not change: adaptive thinking with progress updates, `prefix_mismatch_behavior: "error"` and `fallbacks: "default"` are listed for both 5.6 models, and the run read from the automatic cache on Opus 5.6. Opus 5.6 reads the thinking blocks of a chat begun on a 5.5 model; the 5.5 models cannot read a 5.6 model's, nor Sonnet 5.6 those of Opus 5.6, and the API then leaves those blocks out of that request without an error. Opus 5.6 needs 30-day data retention on the API account, unless Anthropic has cleared it for none. Sonnet 5.6 is on the list from the docs alone; no message was sent to it. Prices are the same as 5.5's.
  - **The run** (`evals/runs/2026-12-21-opus-5-6-medium.json`, medium effort, every case once): 115 of 120 passed, with no fallback and no failed request, for $18.64. The last full run on Opus 5.5 (15 December) passed 109 of 111; on those same 111 cases Opus 5.6 passed 106, and it passed the two that Opus 5.5 failed. One run each cannot say which model is better; the median case took about as long (7 s against 8 s) and cost about the same ($0.146 against $0.142).
  - **What failed**, all five of them passes in the 15 December run. `vague-make-better`: Opus 5.6 made small corrections where Opus 5.5 asked what was meant, in every one of its 16 recorded runs. `skill-make-condensed-wdth`: it said the font had no kerning and left v o unscaled at -30. `skill-harmonize-o`: it offered another fix and asked, where the request named the skill. `glyph-add-eacute`: it drew the missing e and acute accent, and the case allows only é. `ticket-feature-request`: it drafted no ticket, because it looked first and found that Stemma has the feature asked for (`fillLines`, there since before the 15 December run), so that case needs a new request.
- **The page picks the model and effort from an allow-list (11 December 2026; its list and default amended on 21 December 2026).** Kim asked for a model picker and an effort picker in the chat composer. `gateway/config.json` lists what the page may pick: `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5`, and efforts `low`, `medium` and `high`. The gateway refuses anything else, so the page still can't name an arbitrary model or `xhigh` and `max`; the eval runner's in-process effort can. The default stays Opus 5.5 at `medium`, which the evals scored level with `high`. The pick is kept per browser in localStorage and read once per message, so every model call in one turn goes to the same model; a change applies from the next message. Each model may carry its own `thinking` and `fallbacks` in the config, and nothing else, so a model's settings can't change the tools, tool choice, token limit or effort. Haiku 5.5 gets adaptive thinking without progress-update display, keeps block binding, and has no `fallbacks`, because the API reference lists progress-update display and server-side fallbacks for Opus 5.5 and Sonnet 5.5 but not for Haiku 5.5. A live request on 11 December 2026 confirmed Haiku 5.5 accepts block binding and `max_tokens` 64000. One live message each through the gateway on 11 December 2026, at effort `low` with these settings, came back from `claude-sonnet-5-5` and `claude-haiku-5-5` with `end_turn` and no error. A replay and a static preview hide the pickers, since they serve a recording whatever is picked.
- **The default effort is `medium` (Kim, 11 December 2026).** [Agent evals](agent-evals.md) scored `medium` and `high` level on 52 plain-language requests (151 and 150 of 156 runs) and on 12 multi-step requests (28 of 36 runs each), with `medium` cheaper and faster, so `gateway/config.json` keeps `medium`.
- **2026-12-11. Chat edits follow the autonomy decision**: they apply directly with undo, and propose above 20 glyphs or for `alwaysPropose` operations.
- **Images in user messages (12 December 2026).** The gateway accepts `image` blocks with a base64 source in user messages, checks their type, encoding and size (`limits.maxImageBase64Chars`, `limits.maxImages`), raised `maxRequestBytes` from 2 MB to 32 MB, as each call resends the chat with its images, and keeps everything besides image data to the old 2 MB (`limits.maxTextBytes`). A tool result now holds text only. Details and the reasons in [images in the chat](chat-images.md).
- **The API key stays in the local gateway (Kim, 11 December 2026).** The installable offline app keeps calling this local gateway, so the key never reaches the browser; the cost is that a local server must run for the chat to work. A key pasted into the browser and a hosted proxy were the other choices.
- **A refused thinking block is stripped and asked once more (14 December 2026, issue 303).** The gateway keeps `prefix_mismatch_behavior: "error"`, so a history the page changed fails loudly instead of quietly losing reasoning. The page keeps its history append-only (`src/agent/history.js`), and if the API still answers `messages.N.content.M: Invalid signature in thinking block. The block is bound to a different conversation`, it removes that block and every thinking block after it, keeps the stripped history, and asks once more; a second refusal, or a signature refused without "bound to a different conversation" (tampered), ends the request as before. The docs' own recovery is to send `"drop_block"` on that conversation's later requests; removing the blocks by hand is the form they give where the setting can't be sent, and it was chosen because the gateway owns the request settings and the page owns the conversation, so the page fixes its own history and later requests need no new setting. The error is matched only on "The block is bound to a different conversation", as the docs advise; when it names no block, or names an index lower than the page's (the API joins two messages of the same role in a row, as after `pause_turn`), more thinking is stripped, never less. `"drop_block"` on every request was not chosen because the docs advise against using it to hide errors. Source: platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks, checked 14 December 2026.

## Sources

Checked 11 December 2026.

- [Streaming messages](https://platform.claude.com/docs/en/build-with-claude/streaming), Claude docs: event types, deltas, mid-stream `error` events, new event types to be ignored.
- [Migrating to API version 2026-10-21](https://platform.claude.com/docs/en/api/migration-2026-10-21), Claude docs: the `anthropic-version` header for raw HTTP, and `temperature`, `top_p` and `top_k` rejected.
- Claude API reference bundled with Claude Code (model table cached 3 November 2026, read again 11 December 2026 for the pickers): model ids `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5`, effort `low` to `max` on all three; `display: "updates"` and server-side fallbacks listed for Opus 5.5 and Sonnet 5.5, and "refusals have no server-side fallback" for Haiku 5.5; `claude-opus-5-5` as the default model, its `medium` default effort, adaptive thinking only, forced tool choice rejected, server-side fallbacks, eager input streaming with client-side validation.
- Claude docs, checked 21 December 2026 for the 5.6 models: the [Opus 5.6](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide) and [Sonnet 5.6](https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide) migration guides, [preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking) (which models read which thinking blocks), its [prefix checks](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks) and [pricing](https://platform.claude.com/docs/en/about-claude/pricing).
- stemma-prototype `editor/` gateway, `gateway.json` and its live run with `claude-opus-5-5` on 10 December 2026.
- GitHub docs source (`github/docs` repository, read through raw.githubusercontent.com on 11 December 2026, since docs.github.com is not reachable from the build machine): `data/reusables/actions/actions-do-not-trigger-pages-rebuilds.md` ("Commits pushed by a GitHub Actions workflow that uses the `GITHUB_TOKEN` do not trigger a GitHub Pages build"), `content/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site.md` (the GitHub Actions source and the `github-pages` environment) `events-that-trigger-workflows.md` (`workflow_run` runs with `GITHUB_REF` set to the default branch) and `content/actions/reference/security/securely-using-pull_request_target.md` (the default policy that blocks `pull_request_target` in public repositories, enforced from 2 December 2026).
- [Stemma agent tool API](https://claude.ai/artifact/NPSKJowryk3L8mejaX6ccL): the tool catalog, CLI spellings and the runtime model.
