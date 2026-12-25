# Stemma agent evals

Status: spec.
Purpose: Compares the agent at medium and high effort on the request sets, and says how agent evals are run and graded.

> Exported from the live design doc: https://claude.ai/artifact/G3nXTZMs6RuAHg1aX4usHn

2026-12-11 · Kim Granlund

## Results

Medium and high score the same: each passes 50 of 52 cases by majority over 3 runs, and the two cases that differ go one each way. Medium is about 13% cheaper and 0.9 seconds faster per request, so by the rule set before the runs (high only if it wins by 3 or more cases), the recommendation is to keep `medium`.

| Effort | Runs passed (of 156) | Per run (of 52) | Cases passed by majority | Model calls per case | Output tokens per case | Seconds per case | Cost per case |
| --- | --- | --- | --- | --- | --- | --- | --- |
| medium | 151 | 50, 52, 49 | 50 | 5.7 | 617 | 7.5 | $0.027 |
| high | 150 | 51, 50, 49 | 50 | 6.1 | 701 | 8.4 | $0.031 |

Run on 11 December 2026 with `claude-opus-5-5` at commit `879ca64` (this branch merged with main, including draw and anatomy). Cost per case is from runs 2 and 3: the first medium run paid to write the prompt cache for the new tool list. Both efforts asked first on all 6 vague and unknown-word requests in every run, and no run hit a rate limit or a fallback model. An earlier round on the code before the merge agreed: medium 154 and high 152 of 156, no case different by majority.

The set is near its ceiling for both efforts, so it can't separate them. A second set of harder, multi-step requests was built for that.

## Results on multi-step requests

The harder set doesn't separate the two levels either. Medium and high each passed 28 of 36 runs, and the same 10 of 12 cases by majority. High made more model calls and hit the 12-call limit more often, for no gain, so the recommendation stays `medium`.

| Effort | Runs passed (of 36) | Per run (of 12) | Cases passed by majority | Model calls per case | Seconds per case | Cost, 36 runs | Runs stopped at 12 calls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| medium | 28 | 9, 9, 10 | 10 | 8.0 | 11.6 | $1.96 | 2 |
| high | 28 | 10, 8, 10 | 10 | 8.9 | 12.8 | $2.02 | 3 |

The set is `evals/agent-hard.json`: 12 requests that each need several edits (thicken a stem and keep its sidebearing), a reading of one glyph or master before writing another (give the v the o's sidebearings), or a second turn that builds on the first (set a width, then centre the outline). Run on 11 December 2026 with `claude-opus-5-5` at commit `427e4e0`, 3 runs per level.

Both levels failed the same two cases in every run, giving the v the o's sidebearings and making the v as wide as the o, because the tools report metrics only for the glyph in view. Both levels saw the agent read the o's outline correctly and then ask for the o's advance width. The other misses were runs stopped by the 12-call limit, mostly on widening the o's counter: medium passed it 1 of 3 times and high 2 of 3, and high missed adding points on both stems once. Fixing the metrics gap and the call limit would lift both levels, so the set should be run again after those fixes.

## Results on tonight's tools (12 December 2026)

The final run passed 88 of 89 cases and 12 of 12 multi-step cases at medium (`evals/runs/2026-12-12-tools-final-medium.json`, `…-final-hard-medium.json`, commits `4e4a1e1` and `af39a25`, clean tree). The one miss was a case fault: the built-in `outline-review` skill now exists, so the agent rightly asked before writing a second one; with a follow-up answer it passed 3 of 3. All 21 new cases passed.

The first run, before the fixes, passed 84 of 87 and 11 of 12 (`2026-12-12-tools-medium.json`, `…-tools-hard-medium.json`). What it found:

| Finding | Kind | Fix |
| --- | --- | --- |
| "Set up the capitals A to Z" loaded draw-letter and drew 14 capitals instead of making 26 empty glyphs | Agent | A system-prompt line: setting up glyphs is `createGlyphs`, and drawing is a separate request; draw-letter's description says it is not for that. 6 of 6 since |
| Spacing the v like the o: with spacing-from-sides active the agent could not read the o's sidebearings, so it asked | Skill gap | spacing-from-sides lists `metrics` and reads other glyphs with it. 3 of 3 since |
| "Add a Medium master at weight 500": the agent asked which master to copy, since Stemma cannot make an interpolated master | Tool gap; the question is fair | A follow-up answer. An "interpolate a new master" option for `addMaster` is a candidate ticket |
| A slab-serif skill written with `apply serif` (bracket 0) failed a case that expected `edit` or `draw` | Case fault | The case accepts `apply` |

Cost per case was about $0.10 on each first full run and $0.04 on repeats: the first run of a new tool list and system prompt pays for the prompt cache.

## What the runs found

The remaining failures and unneeded questions point at gaps in Stemma's tools and vocabulary more than at the model. Each is a candidate ticket.

| Finding | Seen in (final 6 runs) | Kind | Fix |
| --- | --- | --- | --- |
| The agent mixes up the outside and the counter side of the n's arch: asked for the counter side, it edits the outer curve (s19, top at y 505) instead of s7 (top at y 465) | vague-fix-curve, 3 of 6; the earlier round also put a point on the wrong half | Model error | **Fixed:** a `faces` measure; `anatomy` lists counter-side and outer-side segments, `inspect` shows `faces` |
| Metrics are reported only for the glyph in view, so "How wide is the Bold o?" can't be answered while n is shown | read-width, 4 of 6 | Tool gap | **Fixed:** a `metrics` tool for any glyph and master; `measure` takes full addresses |
| "Super-smooth" alone doesn't resolve; only "super-smooth node" and "g2" do, so the agent asks every time | sel-smooth-to-g2 and node-super-smooth, every run | Vocabulary gap | Add "super-smooth" as an alt label of the G2 node type, with a source |
| Since `draw` arrived, "Make a glyph for é" makes the agent offer to build é from e and an acute first, rather than make the glyph | glyph-add-eacute, 3 of 6 | Judgement | A follow-up answer was added after the final runs; worth a system-prompt line on creating first |
| The chat stops at 12 model calls; high effort hit it | node-super-smooth at high, 1 of 3 (twice in the earlier round) | Limit | **Fixed:** 20 calls, a note two calls before the end, and a stopped turn keeps its edits in the chat |
| Two clear-sounding requests were really ambiguous, and the agent was right to ask: which bottom corner of the right stem, and which height to line two points up at | path-start-point, node-line-up-right-stem | Case wording | Follow-up answers added |

**After the fixes** (11 December 2026, medium effort, the branch that added `faces`, `metrics` and the call budget): 55 of 55 cases passed in one full run (`evals/runs/2026-12-11-fixes-medium.json`), with the 3 new cases. vague-fix-curve, which failed 3 of 6 before, passed 11 of 11 (5 at medium and 5 at high on their own, 1 in the full run). read-width passed 4 of 4 with one `metrics` call. node-super-smooth used 15 model calls in one run, which the old limit of 12 would have stopped. On the multi-step set (`evals/agent-hard.json`), the same branch passed 12 of 12 at medium (`evals/runs/2026-12-11-fixes-hard-medium.json`): hard-space-v-like-o and hard-v-as-wide-as-o, 0 of 6 before, now read the o's metrics with one call, and hard-counter-wider finished in 15 model calls.

The earlier round found a tool gap that main has since closed: the agent couldn't read cap height, so it asked before drawing an I; on the merged code it passed 6 of 6. That round also caught case faults, now fixed: "the inner arch" read as either edge of the arch, so those cases say "the counter side", and one case asked for a Light-only node type change, which always applies to both masters.

## The request set

`evals/agent.json` holds 89 requests (52 in the first round) written the way a designer would type them: no point ids, no selector syntax, Glyphs words where they exist. Each has a reference solution that proves it can be done, and assertions on the font afterwards.

| Category | Cases | What it asks for |
| --- | --- | --- |
| node | 8 | Move, retype, delete and align points ("raise the top of the inside of the n's arch by 10") |
| path | 5 | Reverse, fix directions, start point, delete a counter, draw a square |
| selection | 4 | "This point", "the selected points", every smooth point |
| glyph | 6 | Create H, é and I (with a drawn stem), rename, delete, add a code point |
| metrics | 5 | Width and sidebearings, one master or both |
| variation | 4 | A glyph at an axis location, read-only; a location outside the axis is refused; landmarks of a compatible glyph; a start repaired in one master |
| treatment | 5 | Ink traps (default, depth, baked) and overlap removal with accept |
| segment | 4 | Straighten, curve, add points by halves |
| handle | 3 | Rounder, tension 0.6, longer at the same angle |
| masters | 3 | Bold only, structural edits in every master, every master on request |
| vague | 3 | "Add a point on the shoulder", "make the n look better", "fix that curve" |
| unknown | 3 | Spur, beak and flare: words the vocabulary doesn't know |
| question | 3 | Counts and widths the agent must read back, changing nothing |
| kerning, spacing, anchors, designspace, alternates, derive, metadata, glyphset, refusal | 21 | Tonight's tools: pairs and groups, spacing links, anchors and a built accent, masters, axes and instances, interpolate and landmarks, contextual alternates, a derived italic, family name and master metrics with undo, A to Z, and a contour that isn't there |

The sample font is the prototype's n, o and v in Light and Bold.

## How a case is scored

A case passes when every assertion holds on the font after the last turn. Nothing reads the agent's tool calls or wording, except three read-only questions whose reply must contain the number.

1. A fresh sample font and session, with the case's glyph, master, selection and setup.
2. The first turn goes through the real chat loop and the local gateway. If it changed nothing and opened no proposal, the agent asked, and the case's follow-up answer is sent.
3. Assertions check positions (new points are found by position, since their ids depend on call order), node types, tension, metrics, path direction, live treatments, glyphs, master compatibility and open proposals. Two valid readings are accepted with `anyOf`.
4. Everything the case doesn't name must be identical to the start, so an edit in the wrong master or an extra glyph fails.
5. Rate limits, overloads and dropped streams are retried once and reported, not scored.

Without a key, `node evals/agent-run.mjs --reference` runs every reference solution, and also checks that the untouched font fails each case. A unit test feeds plausible wrong edits (both masters for one, the wrong point, a guessed meaning for an unknown word) and checks that they fail.

## Unknown words kept between sessions

Words the vocabulary doesn't know are now queued with the request they came from, saved in the project as `vocab/unknown.json`, and brought back on open.

- **Where words come from.** A `describe` miss, an unknown word in a selector, or an unknown treatment in `apply`. Only words that occur in the designer's current request are queued, so a name the model invented is not.
- **What an entry holds.** The word, a count, when it was first and last seen, up to five requests, the tools that met it, and `open` or `resolved`.
- **Saving.** The file is merged with what is on disk, so another tab's words and counts survive. A word the vocabulary has since learned opens as `resolved`.
- **Reading it.** The `words` command lists the open queue; `words all` lists every entry.

## Does specimen evidence improve a drawing?

This pilot measures what a supplied reference adds to a single edit. It bypasses retrieval
and does not replace the ten numeral briefs or the release gate in #797. Its twelve public
cells come from the approved #834 inventory at default axes. The rows in
`evals/references/render-study.json` point into `evals/references/render-study.png` in reading order.
Three numeral readings come from the pilot. The other nine are proposals for this experiment,
including Cyrillic, kanji and hiragana. A nominal mapping alone supplies no ornament evidence.

- Run `node --test test/renderStudy.test.js` offline. The inputs and sheet are pinned.
- To replay proposals, run `node evals/references/render-run.mjs --proxy OUT PROPOSALS.json`.
  Use a fresh output directory and one JSON array of 36 objects with `id`, `arm` and `input`
  (the edit tool input, or null for abstention). Keep each designer blind to other arms.
  `packet` in `evals/references/render-study.mjs` captures the first gateway body and separate
  operation help for simulation. Supplying the help changes the information available to the proxy.
- With a key, `node evals/references/render-run.mjs --live OUT` makes up to 72 billed model rounds
  on a clean checkout. The gateway receives an explicit Sonnet 5.6 medium pick on every request.
  Inspect actual model IDs and errors in the attempt log. A fallback or missing receipt invalidates
  a Sonnet comparison. The experiment changes no production prompt or tools.
- Each blank glyph starts at 600 units in two masters. The same family, style, character and part
  appear in all briefs. The arms are text alone, text with one cell, and that pair plus the reading.
  Keep the shuffled order in the attempt log hidden from readers. Give them only the blind plates
  (reference, A, B, C) and the desired features. Score recognition, feature fidelity and preference
  separately before opening the log.
- Score both masters by ink intersection over union after centering the ink and fitting the longer
  dimension to 120 pixels on a 128-pixel square. The reference uses a dark-pixel threshold of 128.
  Preserve aspect ratio. This omits spacing and absolute size, rewards close imitation and is sensitive
  to small shifts of fine strokes. It cannot measure originality, typographic quality or export fitness.
  Check replay and one undo. Failed attempts stay in the denominator at zero and prevent a positive result.
- Require the classified arm to gain at least 0.05 mean overlap and win at least eight pairs against
  **each** control. Report Wilson intervals on wins as descriptive only. One attempt per cell, related
  sketches and a small selected sample do not establish generality. Separately report image versus text.

## Decisions and open questions

- **2026-12-25. The other models of the picker are left out of the hashed gateway config (Kim).** Kim asked for the 5.5 models to leave the picker, and rule X10 would have asked for a paid run of a model that nothing had changed for. The runs that CI grades (`evals/agent-run.mjs`) send no pick, so they are made on the config's default model and say nothing of the others. `configSeen` in `evals/modelView.mjs` leaves the entries of the others out. The render study does pick a model, Sonnet 5.6, and is not graded in CI; what it stores counts that model's entry too. The default model, its own settings, the request, the efforts, the betas and the limits still count, and so do the prompt, the tools and the skills. This narrows what Kim chose on 13 December 2026 to what a run can show. Kim was given the choice on 25 December, this or the whole rule and one paid run, and chose this. The hash is now of what the config says and not of its text, so a change of its spacing alone needs no run either. In runs recorded before today it is of the whole file, so such a run no longer counts as fresh for a change to what the model sees: not on a branch that recorded it earlier and lands later, and not where records are added to its file.
- **2026-12-22. Measure drawing separately from lookup.** Freeze a small cross-script comparison before
  running models. Treat simulated edits and blind model preferences only as exploratory evidence.
  The existing live agent grades and #797 criteria remain unchanged.

Made on 11 December 2026, open to Kim's review in the pull request.

- **2026-12-11. Scores read the font, not the calls.** A case passes on the font afterwards, plus "nothing else changed"; the agent's tool calls are kept for diagnosis only.
- **2026-12-11. Asking first is reported, not punished.** A case with a follow-up passes whether the agent acts or asks, and the asking rate is its own number.
- **2026-12-11. Effort is a gateway setting.** The runner sets it in-process with `--effort`. The runner's requests carry no pick, so `--effort` decides; the chat's effort picker only affects the page.
- **The unknown-word queue lives in `vocab/unknown.json`.** It holds the designer's own requests, so Kim chose on 11 December 2026 to keep it out of git: Stemma lists vocab/ in the project's .gitignore.
- **The effort stays `medium` (Kim, 11 December 2026).** Both sets scored `medium` and `high` level, so `gateway/config.json` is unchanged.
- **A second, multi-step set (11 December 2026).** Kim chose to decide effort after harder evals, so `evals/agent-hard.json` holds 12 multi-step requests, run with `--cases`. It is kept apart from the 52 so earlier scores stay comparable.

- **Eval cases check the font's own records too (12 December 2026).** Every agent case now also asserts that nothing outside the glyphs changed (family name, designspace, font settings, each master's record and kerning) unless the case lists it in `fontTouches`. New assertion kinds: `kerning` (the value a pair resolves to through groups, or that no record applies), `metricsKey` (the spacing link in force), `designAxis`, `derived`, `redoDepth` and `fontOnlyChanged`. A case may pass on the untouched font only when it is marked `changesNothing` (a question or a refusal), and those cases no longer count as asking when clear.
- **Live eval sessions have a project store (12 December 2026).** Each case gets an in-memory store, as the page has, so `derive`, `sample` and `project` run as they do for the designer.
- **Setting up glyphs is not drawing them (12 December 2026).** "Set up A to Z" means `createGlyphs`; the agent draws only when asked. spacing-from-sides may read any glyph's metrics.
- **CI grades recorded runs itself; the recording session's verdict is not trusted (13 December 2026).** From the system atlas: live runs were scored by the session that built the change, with the same model family, and the `pass` in `evals/runs/*.json` was taken as given. `evals/grade-runs.mjs --base HEAD^1` now runs in the Check workflow on every pull request. For each record the change adds or alters (every record of a new run file; in an edited one, only the records that differ from the base), it replays the script (failed calls included, since a failed call can still queue a word) on a fresh case and scores the result against the case as the base branch defines it, in the case file the run names, so a change cannot loosen the bar it is graded on. It scores the replies joined, as the live run did, and a record whose chat stopped stays a fail. A record whose recorded pass differs from the replay fails the job, and so does a record that claims a pass nothing can grade (no script, an infrastructure error, or a case id in no case file). Records listed in `evals/replay-drift.json` are skipped. On a pull request it reads the branch as recorded (`HEAD^2` of CI's merge commit). Cases new in the change are graded against their own definition and listed. It also warns, without failing, when a change edits or deletes an existing case, and when it alters what the model sees (system prompt, gateway config, tools, skills, cases) without adding a clean run recorded with that prompt and config. It uses the same replay as `--replay-runs` (`replayRecord` in `evals/agent-run.mjs`), then scores the case. Replayed against today's code, 886 of 888 older records in `agent.json` and `agent-hard.json` reproduce their recorded verdict, with 13 listed as drift; the two that don't (`glyphset-capitals` and `skill-create-slab-serifs` in 12 December runs) come from code that changed after they were recorded, and the grader never reaches them because it grades only what a change adds or alters. The grader cannot show that a model wrote a script, since a session could write one by hand, and the assertion code (`evals/run.mjs`) is still the change's own. Only a keyed run outside the session closes that (a CI job from 14 to 19 December 2026, below; by hand since). Whether the two warnings should fail is Kim's call. (Superseded in part by the next decision: a change to what the model sees without a fresh run now fails.)
- **A change to what the model sees fails CI without a fresh recorded run (Kim, 13 December 2026).** Kim chose this on a decision card after #264, which left both of its checks as warnings. Editing an existing case stays a warning. What the model sees is hashed by `evals/modelView.mjs`: the system prompt, the gateway config, the tool list as the chat sends it (names, descriptions, input schemas) and the built-in skills. `grade-runs.mjs` computes it at the base branch (in a temporary worktree) and at the change. If it differs, the change must add a run recorded on a clean tree with at least one record and the same four hashes, which `agent-run.mjs` now records (`tools` and `skills` beside `system` and `config`). A run recorded on the branch matches the branch head (`HEAD^2` of CI's merge commit). Hashing what the model actually receives, not the files it comes from, means a code change in a tool file that leaves its description alone needs no run. The system prompt hashed is the file `gateway/config.json` names (`systemFile`), in the grader and in a run's provenance, and a run recorded where git cannot say the tree is clean counts as dirty. If the base view cannot be computed, the grader says why and counts any change under `src/` or `gateway/` as a change; if the change's own view cannot be computed, it fails. Case files no longer count as what the model sees, since a case is the bar, not the prompt. Recording a run needs an API key, so a pull request that changes the prompt or a tool description now needs one.
- **2026-12-22. The flare and overshoot cases judge the reply by what it says was done (#747).** `unknown-flare` looks for the act of reading the word: "I treated it as a flared terminal" and "I assumed flare means ..." pass, and "I treated the flare as one undo step" fails. Where the reply says "it", "this", "that" or "you" for the word, "flared" or "widening" has to follow at once, so "I took this to mean both masters" fails. The case also bounds the advance width of the v, at 490 to 590 in the Light and 530 to 650 in the Bold. The limits are wide because a sound flare may widen the advance; they only stop a runaway width, and 900 used to pass. A case marked `mayAsk` passes whether the chat asks or acts, and asking there no longer counts as asking when clear; only `unknown-flare` is marked, and such a case has no `shouldAsk`. `hard-overshoot` no longer takes "inside" or bare "thick" as a word about the counter, and takes "inner shape", "hole", "stroke weight" and "heavier". The unit tests hold a table of sentences for each pattern and run both over the recorded replies. All 38 recorded runs of the two cases (27 and 11) score as they did before this change. Known to be judged wrongly: "I treated the flare as finished", "I took the flare to mean both masters", "I assumed the flare was meant for both masters" and "It might be better to read flare as a serif" pass; "My reading of flare is a stroke that widens", "By flare I understood a wider stroke end", "I took flare as one that widens", "I read a little flare as 8 units per side", "I took the word to mean a widening" and "I treated it as a serif" fail. For the overshoot, any mention of a listed word passes, whether or not what is said of it is true.
- **2026-12-22. More overshoot may keep the counter or move it along (Kim, #747).** `hard-overshoot` asks for 5 units more overshoot on the o. It now passes with the counter left where it is, which makes the stroke 5 units thicker at the top and bottom, or moved by the same 5, which keeps the thickness. Both masters have to be done the same way, and the reply has to mention the counter or the thickness. The prompt is unchanged. Graded this way, all 11 recorded runs pass, that of Opus 5.6 included; its record still says that it failed the case as it stood.
- **2026-12-22. The multi-step set on Opus 5.6 (Kim approved the run, #747).** `evals/runs/2026-12-22-opus-5-6-hard-medium.json`, medium effort, each case once: 11 of 12 passed, for $2.12. The last full run on Opus 5.5 (15 December) passed 12, for $1.97. `hard-overshoot` failed: asked for 5 units more overshoot on the o, the chat also moved the counter by 5, so the stroke kept its thickness. It said so and offered the other reading. The case expects the counter to stay, as every recorded run on Opus 5.5 left it. The entry above changes the case.
- **2026-12-22. A word the chat does not know may be drawn, if it says so (Kim, #765).** Asked for "a little flare", the chat on Opus 5.6 reads the word as a flared terminal and draws it. Kim chose to accept that: `unknown-flare` passes when the strokes of the v widen at the top in the Light and keep their thickness lower down in both masters, one undo takes it back and the reply says how the word was read. Asking first still passes. The prompt is unchanged. Graded this way, 8 of the 13 recorded runs on Opus 5.6 of 22 December pass (two asked). Four of the others take two or three undos, and one does not say how it read the word. The case no longer counts among those where the chat should ask. For the reference check, which has no reply, `scoreCase` now leaves out what one reading of an `anyOf` asks of the reply.
- **2026-12-22. The stretched curve comes back as a case of its own (#747).** Kim's answer was that the skill stays as it is: where a node moves far, the chat harmonizes and says so. With the milder curve below, no case moved a node far. `skill-harmonize-o-far` drags the Light's h3 by 40 units, and harmonizing slides the nodes 20 and 22 units. A chat that stops to ask leaves the jump, so it fails. The case pins where both nodes land, so a chat that puts the handle back first, which leaves the nodes where they were, fails too. It does not check that the reply says how far the nodes moved. No model has run it under this name. Five recorded runs met the same curve as `skill-harmonize-o`: four passed, the latest on 22 December 2026 among them, and the one of 21 December stopped to ask.
- **2026-12-22. `skill-harmonize-o` gets a milder curve (Kim, #747).** The skill stays as it is, so the case now starts from a curve harmonizing suits. Its setup drags the Light's h3 by 4 units, not 40. The curvature still jumps at both n2 and n5 (by 5.5% and 4.4%; it was 39.5% and 44.4%, and `find` calls 1% a jump), and harmonizing slides each node 2 units (it was 20 and 22), which leaves no jump. The long handle's tension is 0.63 against 0.58 on the other handle of its segment (it was 0.78). The five recorded runs of the case still replay, so `evals/replay-drift.json` is unchanged. No model has run the milder case yet.
- **2026-12-22. The cost estimate uses the run's model (#747).** Every run was priced as Opus. A model with no price now shows no cost, not Opus's, and a test holds that every model the chat can pick has one. Haiku 5.5 is priced for prompts up to 100,000 tokens; the pricing page charges five times as much for a request above that, which a record's summed usage cannot show.
- **CI calls no model (Kim, 19 December 2026).** Kim wants nothing in CI that costs money, so the Agent live workflow is removed; this replaces the two entries below. It never spent any: in the 29 runs that reached the model step with a key, up to 16 December, the API refused every request, first for want of a workspace id and then because the account had no credit. With credit it would have charged on its own, since the `agent-live` environment had no required reviewer to hold a run back. `evals/live-ci.mjs` stays for a run by hand with a key. What is lost: CI no longer shows that a model wrote a recorded run, only that its scripts pass. A change to what the model sees still needs a fresh recorded run, made outside CI.
- **A keyed CI job records the change's cases again, live (Kim, 14 December 2026; removed on 19 December 2026, above).** Kim chose this on a decision card. The job reads the key as `ANTHROPIC_API_KEY`, which must be a secret of the `agent-live` environment, not of the repository: a repository secret is visible to any workflow a pushed branch adds, so the environment's approval would guard nothing. The replay grader shows a recorded script passes, not that a model wrote it. The Agent live workflow (`agent-live.yml`) narrows that gap. Its first job, with no key, runs `evals/live-ci.mjs --dry-run`: when a pull request changes what the model sees (the same four hashes), it collects the cases the change's run records claim as passes (in an edited run file, only the records it adds or alters; a recorded fail or an infrastructure error claims nothing) and fails the change if none is claimed. Only then does the second job start, in the `agent-live` environment, and send those cases through the real chat loop and model at the effort the runs recorded. It scores them against the base branch's case definitions (the change's own for a new case), so the change cannot loosen the cases themselves. A case that fails live runs once more, and a case that fails twice fails the job, because a live model is not deterministic (so a case that passes half the time gets through about three times in four). It runs at most 30 cases and 300 model calls (about $0.12 a case at medium in recent runs); claimed cases past 30 are named in the summary as not run. The run files stay as the job's artifact for 30 days. It never runs for a fork, which GitHub gives no secrets anyway. What it does not close: the runner, the assertion code and the workflow are the change's own, and the change's `src/` has to run next to the key, so a branch pushed to this repository could print the key or make the job pass. Two guards cover that, both settings Kim makes: the key held only by the `agent-live` environment, with Kim as its required reviewer and deployment branches unrestricted (Settings > Environments), so no keyed run starts before Kim has looked at the diff; and a spending limit on the key. GitHub creates the environment unprotected on first use, so until the reviewer is set the live job runs without the gate. The session still records its own run, which the Check job requires; the live job re-runs what that run claims rather than replacing it. Fable reviewed it before merge.
- **The keyed CI job also passes a workspace id (14 December 2026; removed with the job).** Its first run, on PR 337, stopped at the first request: the API answered 400, because the key is not scoped to a workspace and such a key must send `anthropic-workspace-id`. The gateway already sends `ANTHROPIC_WORKSPACE_ID` when it is set, so the job now passes it from an `ANTHROPIC_WORKSPACE_ID` secret of the agent-live environment, beside the key; it stays empty, and nothing is sent, when the secret is absent.
- **A question asked while pointing counts as asking (#398, 15 December 2026).** The runner counted a turn as asking only when the font, the proposals and the view, selection included, were all unchanged. One recorded run of `vague-fix-curve` selected two nodes with `view` to show the curve it meant and then asked which curve to fix. It was scored as not asking, and its follow-up was never sent. A turn now counts as asking when the font and the proposals are unchanged and either the view is unchanged or the turn put a question to the designer (`ask` added one to the session's questions). A view change with no question still counts as acting, so "show me" requests are scored as before. A view change followed by a question now counts as asking, also in a clear case, where it adds to asked-when-clear; no recorded run does that today. The source of truth is the session's question list, not the text of the calls. A Fable review of the plan suggested doing this as well as the prompt fix.

On 11 December 2026 Kim chose to decide the effort level after harder evals. The multi-step set scored medium and high the same (28 of 36 runs each), so the recommendation is still to keep `medium`. Kim then chose `medium`.

## Sources

Checked 11 December 2026.

- Claude API reference bundled with Claude Code (model table cached 3 November 2026): `claude-opus-5-5` prices of $4 input, $20 output and $0.20 cache reads per million tokens, cache writes at 1.25 times input; effort levels `low` to `max`, default `medium`.
- Run files: `evals/runs/2026-12-11-medium.json` and `evals/runs/2026-12-11-high.json` in kimgranlund/stemma-project, with the commit, config and case hashes.
