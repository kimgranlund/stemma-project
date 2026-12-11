# Stemma model gateway

> Exported from the live design doc: https://claude.ai/artifact/BLybMBWEArfK4Ne4SdkN1x

2026-12-11 · Kim Granlund

The chat agent now calls Claude through a local gateway that holds the API key, while every tool call runs in the page against the same session the canvas uses. It ports the stemma-prototype gateway (`editor/server.py`) to the browser app as runtime JS with no build step and no new dependencies.

## How a chat turn flows

The model call is the only network hop; the tools run in-process, so a chat edit and a canvas drag are the same registry operation.

1. The designer types in the Chat card. A line starting with `/` or `>` runs as a CLI command instead.
2. The page (`src/agent/chat.js`) posts the whole conversation, and nothing else, to `POST /api/messages` on the local dev server.
3. The gateway (`gateway/gateway.mjs`) checks the conversation, adds the model, system prompt, tool list and request settings, and streams the Messages API answer back unchanged.
4. The page rebuilds each content block from the event stream (`src/agent/stream.js`), shows text as it arrives, and checks the stop reason before running anything.
5. Each `tool_use` block runs through `modelTools.dispatch` against the session, which validates the input, calls the session tool and returns a result or a teaching error.
6. All tool results go back in one user message and the loop repeats until the model answers without a tool call. Only then is the turn added to the chat history.
7. Every tool call is also logged as its CLI line, so `chat.script()` replays the transcript through `runCommand`.

## Who owns what

The page owns the conversation and the font; the gateway owns everything that costs money or reaches the network.

| Part | Owns | File |
|---|---|---|
| Page | The conversation (append-only), the tool loop, every tool call, the font and its undo history | `src/agent/chat.js`, `src/agent/chatPanel.js` |
| Tool table | The 10 model tools, their JSON Schemas, effects and CLI spellings, built from the session tools and the operation registry | `src/agent/modelTools.js` |
| Gateway | The API key, the pinned endpoint, retries before the first byte, timeouts, request limits, replay and record | `gateway/gateway.mjs`, `gateway/upstream.mjs` |
| Config | Model `claude-opus-5-5`, API version `2026-10-21`, betas, adaptive thinking with progress updates, effort `medium`, server-side fallbacks, prompt caching, limits | `gateway/config.json` |
| System prompt | How the agent grounds words, selects before it changes, addresses by stable id and reports results | `gateway/system.md` |

The model sees `context`, `find`, `inspect`, `measure`, `edit`, `apply`, `check`, `commit`, `history` and `describe`. `edit`'s operation enum is the registry's names, so a new operation reaches the model with no extra code. `script` and `render` stay off the list until code mode and image rendering exist.

## Safety rules

The key never reaches the page, a log, a recording or the repository.

- **Key from two places only.** `ANTHROPIC_API_KEY`, and `ANTHROPIC_WORKSPACE_ID` for a key not scoped to a workspace, from the environment or one line of the repo's `.env`. `.env` is git-ignored and no other name is read.
- **Loopback only.** The dev server binds to 127.0.0.1 (it bound to every interface before) and answers only to Host `127.0.0.1:PORT` or `localhost:PORT`, which blocks DNS rebinding. A POST with any other Origin is refused, so another site open in the browser can't spend the key.
- **No dotfiles.** The static server never serves a path with a segment starting with `.` (`.env`, `.git`) or the `gateway/` folder.
- **The page sends only messages.** Roles are user and assistant, the first and last message are the user's, and blocks are limited to text, tool results, thinking, tool use and fallback. Model, system, tools and every request setting come from the gateway. Requests are capped at 2 MB and 400 messages.
- **Pinned endpoint, no redirects.** `https://api.anthropic.com/v1/messages` is fixed in code, not config, and redirects are refused.
- **Retries only before the first byte.** 408, 429, 5xx and 529 are retried twice with backoff; once the stream starts, a failure ends it with an error event instead of repeating output.
- **Redacted errors.** Upstream error text has the key and workspace id replaced, and a 401 says only that the key was refused.
- **Nothing kept from a failed turn.** A refusal, a cut-off tool call, a stream error or Stop leaves the chat history as it was. Edits that tools already made stay in the font, each as its own undo step.

## Modes, tests and evals

The gateway runs live, replays recorded streams with no key, or records live streams for later replay.

| Mode | Command | Needs |
|---|---|---|
| Live | `npm start` | `ANTHROPIC_API_KEY` |
| Replay | `npm start -- --replay gateway/replay` | Nothing; serves the `.sse` files in order |
| Record | `npm start -- --record gateway/recordings` | A key; saves each upstream stream (git-ignored) |
| Off | `npm start` with no key | Chat answers with how to add a key; `/` commands still work |

The two committed replay turns in `gateway/replay/` are hand-written in the live event format, not recorded from the API; they say so in their first line. No live call has been made from this repository yet.

- `test/gateway.test.js`: config checks, the upstream body, Host, Origin and dotfile refusals, retries, redaction, redirects, and a full chat turn over HTTP in replay mode.
- `test/chat.test.js`: the tool loop, append-only history, refusal, cut-off tool calls, malformed input repair, tool errors, pause_turn, stream errors and fallback echo.
- `test/modelTools.test.js`: the tool list matches the registry, inputs are validated, and every model call's CLI line replays to the same font.
- `evals/geometric.json`: three `model` cases run tool calls `{ tool, input }` through the same dispatcher and check the geometry, including the arc-length midpoint at (189, 449) in Light.

## Decisions

Made on 11 December 2026 for this first version, open to Kim's review in the pull request.

- **Where the key lives: a local loopback gateway** in the dev server, as in stemma-prototype. Kim has not chosen yet. Only `gateway/` and `httpTransport` know about it, so a browser-held key or a hosted proxy would replace those two and leave the loop and tools alone.
- **Raw HTTP, no SDK.** The repo takes no runtime dependencies without Kim's approval, so the gateway uses Node's built-in `fetch` and the page parses the event stream itself.
- **The page runs the loop.** The tools need the live font, which lives in the page, so the gateway is stateless and holds no conversation.
- **Model and settings** follow the prototype's verified live run of 10 December 2026: `claude-opus-5-5`, API version `2026-10-21`, adaptive thinking shown as progress updates, effort `medium`, `fallbacks: "default"`. Prompt caching is on, with the tool list in a fixed order.
- **Chat edits follow the autonomy decision**: they apply directly with undo, and propose above 20 glyphs or for `alwaysPropose` operations.

## Open questions

- Where should the API key live for the installable offline app: this local gateway, a key the designer pastes into the browser, or a hosted proxy?
- Effort: keep `medium`, or use `high` for multi-step edits at the cost of more tokens per turn?
- Should the first live run be recorded into `gateway/replay/` to replace the hand-written turns?

## Sources

Checked 11 December 2026.

- [Streaming messages](https://platform.claude.com/docs/en/build-with-claude/streaming), Claude docs: event types, deltas, mid-stream `error` events, new event types to be ignored.
- [Migrating to API version 2026-10-21](https://platform.claude.com/docs/en/api/migration-2026-10-21), Claude docs: the `anthropic-version` header for raw HTTP, and `temperature`, `top_p` and `top_k` rejected.
- Claude API reference bundled with Claude Code (model table cached 3 November 2026): `claude-opus-5-5` as the default model, its `medium` default effort, adaptive thinking only, forced tool choice rejected, server-side fallbacks, eager input streaming with client-side validation.
- stemma-prototype `editor/` gateway, `gateway.json` and its live run with `claude-opus-5-5` on 10 December 2026.
- [Stemma agent tool API](https://claude.ai/artifact/NPSKJowryk3L8mejaX6ccL): the tool catalog, CLI spellings and the runtime model.
