# Skills in the chat

Status: spec.
Purpose: Chat skills: short Markdown how-tos the model loads by name, built-in or a project's own.

A skill is a short how-to guide for a common request, written as one Markdown file. The chat model sees only each
skill's name and description; it loads a skill's full text with the `skill` tool when a request matches, and the
designer can call one directly with `/name`. Built-in skills ship with the app; a project's own skills live in its
`.stemma` folder and replace a built-in of the same name.

Status: built on 11 December 2026 (PR 35); the chat writing skills added the same day. The plan was reviewed by a separate agent before it was built;
its findings are folded in below.

## A skill file

```
---
name: ink-traps
description: Add ink traps to the sharp inside corners of a glyph, live, so the joins stay open at small sizes.
tags: [inkTrap, concaveCorner, crotch]
triggers: ["ink trap", "ink-bleed well", "fills in at small sizes"]
tools: [context, find, inspect, apply, check]
ops: [setSidebearings]   # optional: the operations edit may use
scope: case=lower         # optional: which glyphs it is meant for (advice)
---
# Ink traps

Steps, rules and examples in plain Markdown.
```

| Field | Required | Rule |
|---|---|---|
| `name` | yes | Lower-case words joined by hyphens, at most 40 characters, the same as the file name. Not a CLI command or a tool name, so `/name` is never ambiguous. |
| `description` | yes | One sentence on what it does and when to use it, at most 250 characters. This is what the model reads in the catalog. |
| `tags` | yes | Vocabulary concepts (`src/vocab/schemes`). Built-ins must use exact concept ids; a project skill may use any label the vocabulary resolves. |
| `triggers` | no | Up to 12 phrases a designer might say. Shown in the catalog as "use when", and used by `skills <words>` to match. |
| `tools` | yes | The model tools the skill may call (`context`, `find`, `edit`, `apply` ...). `skill`, `context` and `describe` are always allowed. |
| `ops` | no | The L0 operations `edit` may use while the skill is active. Needs `edit` in `tools`. |
| `scope` | no | A glyph filter in the selector language (`case=lower`, `n,o`). Shown to the model as advice, never enforced. |
| body | yes | At most 10,000 characters, so the `skill` tool's answer is never cut. |

The frontmatter is a small YAML subset, parsed by hand with no dependency: `key: value`, quoted strings, `[inline,
lists]`, `- item` lists and `#` comments. Anything else is an error that names the line.

A skill's effect (`read-only`, `proposes` or `edits`) comes from its tools' effects, so the catalog says which skills can change
the font without a separate tag.

## The registry

- `src/skills/builtin/*.md` are the built-ins. `node scripts/build-skills.mjs` checks them strictly and writes
  `src/skills/registry.json`; `npm run validate` runs it with `--check`, which fails on any problem or when the
  registry is stale. The page imports the registry as one JSON module.
- `src/skills/skill.js` parses and checks a file (`readSkill`) and builds a skill set (`createSkillSet`): `list()`,
  `get(name)`, `catalog()`, `match(text)` and the problems found. The session holds one set, built-ins first with the
  project's skills over them.
- **Project skills** are `.stemma/skills/*.md`. They are read when a project opens and checked leniently: a skill with a
  problem is left out and the problem shows in the open report and in `skills`; a tag the vocabulary does not know is
  dropped and queued in the unknown-word queue (source `skill <name>`), never guessed. A save writes or deletes a file
  in `skills/` only for a skill proposal the person accepted (see "Skills the chat writes"), and exports carry it as it
  is. To change a project skill, ask the chat, or edit the file and open the project again; a skill edited in a linked
  folder is not re-read while the project is open.

## In the chat

1. **The catalog.** The first message of a conversation opens with a `<skills set="…">` text block: one line per skill
   with its name, description, tags, effect and triggers, at most 8,000 characters (triggers are dropped first, then
   the last skills, which are named as left out). When the skill set changes, for example when a project with its own
   skills opens, the next message carries a fresh block. Earlier messages are never rewritten.
2. **Loading.** `skill { name }` returns the skill's text: the tools it allows, its tags, any scope, and its body. The
   skill is active from then until the request ends. `skill { query }` lists matching skills; `skill {}` lists all.
3. **`/name`.** In the chat box a line starting with `/` runs a CLI command when it names one (`/undo`, `/skills`),
   and otherwise sends the rest of the line to the model with that skill's text in front of it, active from the
   start. A command always wins over a skill, and a name that is neither is refused with the list of skills. A line
   starting with `>` is always a command. The transcript records `skill <name>`, so the chat still replays as a script.
4. **Tool limits.** While skills are active, a call to a tool none of them lists is refused with a teaching error that
   names the skill and its tools. If every active skill that lists `edit` also lists `ops`, an `edit` step whose
   operation is not in them is refused too. A refused call changes nothing and has no CLI line, so a replayed script
   never runs it. Refusals have their own limit (3 rounds in a row) and their own message, apart from malformed calls. Refused rounds still count against the request's 20-call budget, and both stops keep the turn, closed with a note naming the edits already made.

The limits are a guard rail that keeps the model on the skill's steps, not a security boundary: loading another skill
widens them, and a project skill may list any tool. The safety line is unchanged and applies to every call, with or
without a skill: an edit is one undo step labelled with its why, and an edit over the review threshold, or one using an
operation in `alwaysPropose`, comes back as a proposal (settled decision SD3, `docs/INDEX.md`). The CLI and the eval runners call
tools directly and are not limited.

## Built-in skills

| Skill | What it does | Tools |
|---|---|---|
| `ink-traps` | Finds sharp inside corners, applies live ink traps with the font's defaults, reports counts and skips, checks; changes traps that are there. | context, find, inspect, cuts, apply, tune, check |
| `letter-system` | Plans or judges a set of letters: what to draw first, and the widths, bar heights and arm lengths they share. | context, metrics, anatomy, measure, draw, view, edit, check |
| `inline-and-line-fills` | Cuts an inline along the strokes, or draws the letter as lines, live: which pattern, end and width, and what a refusal means; changes or takes off one that is there. | context, find, anatomy, cuts, apply, tune, edit (detachTreatment), check, view |
| `draw-letter` | Draws a whole letter from the font's measurements and reports what was measured or assumed. | context, draw, anatomy, check, edit |
| `spacing-from-sides` | Sets sidebearings from straight and round control glyphs, one master at a time. | context, anatomy, inspect, measure, edit (setSidebearings, setWidth), check |
| `outline-review` | A read-only review: direction, compatibility, open paths, handles, extremes. | context, check, find, inspect, measure |
| `make-skill` | Writes, changes or deletes a project skill, from what was just done or from a description, as a proposal. | writeSkill, find, inspect |
| `add-weight-axis` | Adds a wght axis, a second master copied with the same point ids, named instances, and checks compatibility. | context, metrics, anatomy, edit, check, interpolate |
| `make-condensed` | Starts a Condensed or Extended master at wdth 100 k: a horizontal-only offset that the x scale cancels, so stems keep their weight; anchors, components and kerning scale too. | context, metrics, anatomy, kerning, edit, check, interpolate |
| `change-contrast` | Thins horizontals or thickens stems with a one-direction offset, putting heights back with a y scale. | context, metrics, anatomy, edit, check, interpolate |
| `fix-overshoots` | Sets overshoot zones if missing and moves rounds that stop on a line into their zone, per master. | context, metrics, find, inspect, edit, check |
| `harmonize-curves` | Lines up kinked smooth nodes, harmonizes G1 nodes to G2 (`setNodeType g2`), balances uneven handles. | context, find, measure, inspect, edit, check |
| `figure-sets` | Tabular figures as centred components (.tf), oldstyle placeholders (.osf) if asked, and tnum, pnum, onum, lnum from names. | context, metrics, kerning, edit, check |
| `case-punctuation` | .case punctuation as components raised to the cap-height middle, and case from names. | context, metrics, kerning, edit, check |
| `add-ligatures` | Ligatures from components (f_i.liga, f_l.liga), and liga and dlig from names. | context, metrics, edit, check |
| `stylistic-set` | Renames alternates to .ssNN and turns that set on from names. | context, find, kerning, edit, check |
| `vertical-metrics` | Sets typo and hhea metrics to a 1.2 em line with gap 0, win metrics that clear every glyph, and Use Typo Metrics on (`setLineMetrics`). | context, metrics, edit |
| `kern-audit` | Read-only: group conflicts, redundant exceptions, master gaps and missing classic pairs. | context, kerning |
| `compare-masters` | Read-only: compatibility, landmarks on failures, and collapsing counters at every instance and axis end. | context, check, landmarks, interpolate |

## Skills the chat writes

Added 11 December 2026, after Kim asked that "the chat should know how to make skills too". The designer asks in their
own words ("make a skill from what we just did", "create a skill for adding slab serifs", "change my ink-trap skill",
"delete the slab-serifs skill"); the model loads `make-skill` and uses one more tool, `writeSkill`.

| Action | Effect | What it does |
|---|---|---|
| `draft [name]` | read-only | Plain text: the file format, the tools and operations a skill may list, the skills there are, and a record of the work since the project opened, built from the session log (finds with their selectors and counts, edits, applies with their parameters, draws, canvas gestures, accepts), with the undo labels and the steps undone since. The last 40 entries, at most 6,000 characters, so it is never cut. With a name, that skill's current text (a built-in is rebuilt from its record). |
| `check { text }` | read-only | Validates the file as saving would and returns the normalised record. Holds nothing. |
| `create { text, why }` | proposes | A new project skill. Refused if a project skill has the name ("use update") or a built-in does. |
| `update { text, why }` | proposes | Replaces a project skill, or makes a project copy over a built-in. |
| `delete { name, why }` | proposes | Removes a project skill; deleting a copy over a built-in brings the built-in back. Rename is delete plus create. |

**Checks.** The same rules as a project skill, stricter in two ways: a tag the vocabulary does not know is a problem,
not a dropped tag (the word is still queued, never guessed), and no field may contain a `<skill>` or `<skills>` tag,
since the chat frames skills with them. A person's own hand-written file keeps the lenient load.

**Always a proposal, saved only by the person.** A skill becomes instructions the model follows later, so the agent
never makes one active itself: every write is held as a `$p` proposal, whatever `alwaysPropose` says. The decision
card and the Decisions tab show the description, tools, operations, effect and tags in full, with the file (or, for
an update, a line diff, open by default) one click away. **Save skill** or `accept $p4` saves it; `commit` refuses,
in the chat and in a replayed script, as it does for exports. Accepting:

1. refuses if the file changed since the proposal (a hash of the old text travels with it), so two proposals for one
   name cannot overwrite each other;
2. writes or removes `skills/<name>.md` in the same journaled save as the font (a project that was never saved
   becomes one; a read-only project refuses); the proposal stays open if the save fails;
3. syncs a linked folder through the usual sync, and reports a conflict if the file changed on disk;
4. rebuilds the skill set, so the next chat message carries a fresh catalog and `/name` works at once.

Skill proposals live with export proposals (one map of decisions the person accepts), so opening another project
closes them and one never lands in the wrong project. They are not saved across a reload.

**CLI.** `writeskill draft [name]` and `writeskill {"action":"create","text":"...","why":"..."}`: one JSON object, so a
skill body that quotes `edit ... -- why` never splits the line. A replayed script makes the proposal again and never
writes a file; replaying a create after the skill was saved is refused with "use update".

## Commands

```
skills                list every skill, with problems in project skills
skills ink trap       skills that match the words (vocabulary terms and triggers)
skill ink-traps       print a skill's text
writeskill draft      the format, tools, operations and the record of the work, for a new skill
writeskill {"action":"update","text":"---...","why":"House depth"}   a proposal; accept $p4 saves it
/ink-traps on the n   (chat box) send the request with the skill loaded
```

## Differences from Claude Code's skills

Claude Code's skills were the model (Claude Code docs, "Extend Claude with skills", read 11 December 2026): a
`SKILL.md` with `name` and `description` frontmatter, descriptions loaded up front and the body only when used, and
`/skill-name` to run one. Stemma differs on purpose:

- One file per skill (`name.md`) rather than a folder with `SKILL.md`, as Kim asked for simple single-file docs.
- Claude Code's `allowed-tools` grants tools without asking for permission; Stemma's `tools` limits the model to
  them. Stemma has no permission prompts to skip, and a limit keeps a skill's steps predictable.
- In Claude Code a personal skill wins over a project one. In Stemma the project's skill wins over the built-in, so a
  type studio can replace a built-in with its own house rules.
- Tags are required and come from Stemma's vocabulary.

## Drawing a companion

Open a blank glyph and attach an image of other characters in the same design. The [image tray](chat-images.md#draw-a-companion) offers **Draw companion**. For example, open a blank S and attach C, O and 3. Ask for the endings of C, weight of O and waist of 3. The [built-in skill](../../src/skills/builtin/draw-companion.md) asks the model to name an observed trait and check its meaning with `lookupReference`. A definition explains a word. The image supplies the evidence. A separate approved numeral search can supply reviewed observations when the designer requests it.

The [chat guard](../../src/agent/companion.js) binds this turn to the original project and glyph. It requires a companion image in this message, a definition returned in an earlier round, and an empty drawing in every master. It accepts a single proposal of up to 24 drawing steps. Each has only `op` and `args`. The ordinary editor checks the operation's arguments and applies its normal review policy. The designer can apply, reject or undo the proposal in the existing cards.

For this skill each segment must have zero or two handles, including across the end of a closed path. Anchors are finite numeric pairs. A handle adds the marker `"o"`. Do not duplicate the first anchor to close the path. Open strokes start and end on anchors. This is a construction check. It cannot assess style, spacing or whether an inferred join belongs in the family.

## Decisions

- **2026-12-25. What we know about drawing letters goes into the guides (Kim's yes to the knowledge list, groups A, B and F).** Thirteen guides say more, and two are new: `letter-system` and `inline-and-line-fills`. The tool calls they name were run on the sample font. What an app makes of a weight is from the [OpenType wght axis](https://learn.microsoft.com/en-us/typography/opentype/spec/dvaraxistag_wght): 1 to 1000, Regular at 400, compared with `usWeightClass` and CSS `font-weight` (checked 25 December 2026). A guide that applies a treatment also allows `cuts` and `tune` (26 December 2026): without them the agent could not change an inline that was there, which the paid run showed.
  - *Two lessons from a real chat.* The agent looks at every master before it says a letter is done, and it builds a letter from the ready-made parts (stem, bar, arch, bowl, leg, diagonal, round, arc) before it draws a curve of its own. `describe skeleton` lists those parts; nothing told the agent of them before.
  - *`draw` leaves the strokes overlapping.* Only when the designer asks for one outline does the agent join them, with `removeOverlap` as a second step.
  - *"Rounder" is closer to a circle and "squarer" its opposite (Kim).* Rounder sets the handles to a tension of 0.55, squarer and fuller to 0.75, flatter to 0.45. A circle is 0.55 only over a quarter turn; a shorter arc has another number. The words and their numbers are in [the lexicon](lexicon-taxonomy-ontology.md#decisions).
- **2026-12-22.** Make companion drawing opt-in from an attached image. Keep its one-proposal limit, target, vocabulary and curve checks in chat even if another skill loads. The CLI replays the resulting proposal and the person's separate decision through existing operations.

Made on 11 December 2026, open to Kim's review in the pull request.

- **2026-12-11. The catalog goes in the first user message, not the system prompt.** The gateway still sets the system prompt and
  the tool list on its own, so the prompt-cache prefix is the same in every project, the page still sends only
  messages, and text from a project folder never sits at system-prompt authority.
- **2026-12-11. Limits are strict for the whole request.** There is no way for the model to end a skill early; the designer's next
  message starts clean.
- **2026-12-11. `scope` is advice in v1.** There is no single place every tool's targets pass through to enforce it.
- **2026-12-11. Tags are vocabulary concept ids only**, with no separate "kind" facet: the effect from the tools covers read-only
  versus editing.
- **2026-12-11. A committed generated file is allowed under "no build step".** `src/skills/registry.json` is generated and
  committed, the app runs from it as it is, and `npm run validate` fails when it is stale. This is the repo's first
  generated file with a freshness check.
- **2026-12-11. Skill names may not be command or tool names**, so `/name` is never ambiguous; commands win.

- **The agent writes skills only as proposals the person saves (11 December 2026).** Not tied to `alwaysPropose`:
  a skill is future instructions, so this is a fixed rule like the safety line. The model cannot `commit` one.
- **Agent-written skills must use known tags (11 December 2026).** An unknown tag is refused and queued; the person's
  own files keep the lenient load.
- **The work record comes from the session log, not the chat transcript (11 December 2026).** The log covers the
  canvas, the CLI and every chat, survives a chat reset, and leaves out refused or failed calls; the chat's own tool
  calls are in the model's context anyway.
- **The catalog is resent when it differs from the newest one sent (11 December 2026)**, not from any earlier one, so a
  set that changes and changes back is listed again.
- **A `skill` concept joins the model scheme (11 December 2026)** so `make-skill` has a tag of its own; the nearest
  existing concepts (`proposal`, `check`) would have offered it for unrelated requests.
- **2026-12-11. A skill's effect can be `proposes`**: its tools only hold proposals (as `make-skill`'s do).
- **spacing-from-sides reads other glyphs with `metrics`; draw-letter is not for setting up empty glyphs (12 December 2026).** Both from the agent evals on the new tools: details in `agent-evals.md`.
- **2026-12-14. Twelve chat commands become built-in skills.** Kim asked for a library of chat commands (font transformations and design workflows) and then for the second twelve to be built: add-weight-axis, make-condensed, change-contrast, fix-overshoots, harmonize-curves, figure-sets, case-punctuation, add-ligatures, stylistic-set, vertical-metrics, kern-audit and compare-masters. A command is a skill, so `/make-condensed` works in the chat with no new mechanism, and each one's steps name real tools and operations, which `npm run validate` checks. Three new pieces came with them: `offsetPaths` horizontal and vertical (reference-images.md), `setFeaturesFromNames` and `setLineMetrics` (stemma-project-folder.md). Each skill has a reference case in `evals/agent.json` (or `evals/geometric.json`) that checks the font, not the calls. The first twelve commands on the commands page are not skills yet.
- **2026-12-14. Five commands fixed after a value review.** Kim had two independent reviews (Fable and Sonnet) score the command skills; both found real flaws, checked by hand before changing anything. vertical-metrics now defaults to a 1.2 em line with line gap 0 and hhea equal to typo, the space added half above and half below, because the old default (master ascender and descender, gap 0) gave a 1.0 em line that sets too tight; the Google Fonts guide (googlefonts.github.io/gf-guide/metrics, read 14 December 2026) asks for gap 0, hhea equal to typo and an ascender plus descender 20 to 30% above the UPM. add-weight-axis and change-contrast put heights back with a vertical scale only in glyphs that span one band (baseline to x-height or cap height): in h or p one scale cannot hold the x-height and the ascender, and the shoulder drifted by about 17 units; the others are listed with how far each line moved. fix-overshoots had 1.5% of 500 as 12 (it is 7.5); it now suggests about 2% (10 at an x-height of 500), keeps zones under 25 units as Glyphs does (forum.glyphsapp.com/t/alignment-zones/5529, read 14 December 2026), and lets the round arches of n, m and h and the bowl of u overshoot. harmonize-curves balances handles only when asked, since uneven tension is often drawn on purpose, and says before the edit that typing a node g2 moves it in every master. make-condensed puts the master at wdth 100 k (80 for 0.8), since the OpenType wdth axis is a percentage of the normal width (learn.microsoft.com/typography/opentype/spec/dvaraxistag_wdth, read 14 December 2026), and scales anchors, component offsets and kerning with the outlines (agent-tool-api.md).
- **2026-12-15. A skill does not turn a plain request into a question (#397).** The `stylistic-set` skill loads for "Rename the o to o.ss01" (its trigger `ss01` matches), and in all four runs recorded on 15 December (`evals/runs/2026-12-15-main-medium.json`, `-main-repeats-medium.json`) the agent asked instead of renaming, on the false premise that the renamed glyph would stop typing (`renameGlyph` keeps unicodes). The skill now asks only when the alternates or the number are open, does a bare rename as asked, and then says what the set still lacks (a default glyph, the feature) and offers it. The trigger stays: loading the skill for an ss rename is right; its steps were wrong.

## Not built yet

- Re-reading skills from a linked folder while a project is open (an update proposal diffs against the text as last
  read). Skill proposals are not kept across a reload.
- A `/` autocomplete in the chat box.
- Enforcing `scope`.
- Live agent evals with skills: one reference case (`skill-slash-ink-traps`) is in `evals/agent.json`, but no live run
  has scored it yet.

## Sources

- Claude Code docs, "Extend Claude with skills", https://code.claude.com/docs/en/skills (read 11 December 2026):
  `SKILL.md` frontmatter, `allowed-tools` as a permission grant, descriptions loaded up front, `/skill-name`, and
  personal over project on a name clash.
