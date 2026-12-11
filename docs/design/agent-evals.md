# Stemma agent evals

> Exported from the live design doc: https://claude.ai/artifact/G3nXTZMs6RuAHg1aX4usHn

2026-12-11 · Kim Granlund

## Results

Both efforts pass all 52 cases by majority over 3 runs, and no case passes at one effort and fails at the other, so the set gives no reason to pay for `high`. Medium is about 12% cheaper and 1 second faster per request. By the rule set before the runs (high only if it wins by 3 or more cases), the recommendation is to keep `medium`.

| Effort | Runs passed (of 156) | Per run (of 52) | Model calls per case | Output tokens per case | Seconds per case | Cost per case | Cost of 3 runs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| medium | 154 | 51, 52, 51 | 5.9 | 703 | 8.1 | $0.028 | $4.34 |
| high | 152 | 52, 51, 49 | 6.3 | 797 | 9.2 | $0.032 | $4.94 |

Both efforts asked first on all 6 vague and unknown-word requests in every run. No run hit a rate limit or a fallback model. Model `claude-opus-5-5`, run 11 December 2026 at commit `b3cfc90`; costs use the published per-token prices.

The set is near its ceiling for both efforts, so it can't separate them. Telling them apart needs harder, multi-step requests (draw a glyph, space a group, fix a family of curves), which should come with the glyph creation work.

## What the runs found

The remaining failures and unneeded questions point at gaps in Stemma's tools and vocabulary more than at the model. Each is a candidate ticket.

| Finding | Seen in | Kind | Fix |
| --- | --- | --- | --- |
| The agent can't read cap height or other master metrics, so it asks before drawing an I to cap height | glyph-draw-I, every run at both efforts | Tool gap | Add master metrics to `context` |
| Metrics are reported only for the glyph in view, so "How wide is the Bold o?" can't be answered while n is shown | read-width, 1 of 6 runs at high (and 2 of 6 in an earlier round) | Tool gap | Let `context` or `measure` take a glyph |
| "Super-smooth" alone doesn't resolve; only "super-smooth node" and "g2" do | node-super-smooth, sel-smooth-to-g2 | Vocabulary gap | Add "super-smooth" as an alt label of the G2 node type, with a source |
| The chat stops at 12 model calls; high effort hit it twice | segment-split-stem, glyph-add-eacute at high | Limit | Raise `maxRounds`, or count only calls that make progress |
| The agent misread which way a segment runs (it said s19 runs down the right side; it runs down the left) and put the point on the wrong half | vague-point-on-shoulder, 1 of 6 runs at medium | Model error | Have `inspect` say where each segment starts and ends |
| Two clear-sounding requests were really ambiguous, and the agent was right to ask: which bottom corner of the right stem, and which height to line two points up at | path-start-point, node-line-up-right-stem | Case wording | Follow-up answers added |

The runs also caught case faults, now fixed: "the inner arch" read as either edge of the n's arch, so those cases now say "the counter side". One case asked for a Light-only node type change, which always applies to both masters; the agent rightly asked, so the case changed after the final runs and was re-run alone (3 of 3 pass at each effort).

## The request set

`evals/agent.json` holds 52 requests written the way a designer would type them: no point ids, no selector syntax, Glyphs words where they exist. Each has a reference solution that proves it can be done, and assertions on the font afterwards.

| Category | Cases | What it asks for |
| --- | --- | --- |
| node | 8 | Move, retype, delete and align points ("raise the top of the inside of the n's arch by 10") |
| path | 5 | Reverse, fix directions, start point, delete a counter, draw a square |
| selection | 4 | "This point", "the selected points", every smooth point |
| glyph | 6 | Create H, é and I (with a drawn stem), rename, delete, add a code point |
| metrics | 5 | Width and sidebearings, one master or both |
| treatment | 5 | Ink traps (default, depth, baked) and overlap removal with accept |
| segment | 4 | Straighten, curve, add points by halves |
| handle | 3 | Rounder, tension 0.6, longer at the same angle |
| masters | 3 | Bold only, structural edits in every master, every master on request |
| vague | 3 | "Add a point on the shoulder", "make the n look better", "fix that curve" |
| unknown | 3 | Spur, beak and flare: words the vocabulary doesn't know |
| question | 3 | Counts and widths the agent must read back, changing nothing |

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

## Decisions and open questions

Made on 11 December 2026, open to Kim's review in the pull request.

- **Scores read the font, not the calls.** A case passes on the font afterwards, plus "nothing else changed"; the agent's tool calls are kept for diagnosis only.
- **Asking first is reported, not punished.** A case with a follow-up passes whether the agent acts or asks, and the asking rate is its own number.
- **Effort is a gateway setting.** The runner sets it in-process with `--effort`; the page still sends only messages.
- **The unknown-word queue lives in `vocab/unknown.json`.** It holds the designer's own requests and is committed with the project.
- **The effort setting is unchanged.** `gateway/config.json` stays at `medium` until Kim chooses.

Open question for Kim: keep `medium`, as the runs suggest, or switch to `high`?

## Sources

Checked 11 December 2026.

- Claude API reference bundled with Claude Code (model table cached 3 November 2026): `claude-opus-5-5` prices of $4 input, $20 output and $0.20 cache reads per million tokens, cache writes at 1.25 times input; effort levels `low` to `max`, default `medium`.
- Run files: `evals/runs/2026-12-11-medium.json` and `evals/runs/2026-12-11-high.json` in kimgranlund/stemma-project, with the commit, config and case hashes.
