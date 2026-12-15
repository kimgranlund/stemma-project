# Stemma agent tool API

> Exported from the live design doc: https://claude.ai/artifact/NPSKJowryk3L8mejaX6ccL

2026-12-11 · Kim Granlund

## Summary

Stemma's agent should drive type design through about a dozen consolidated tools that sit on one shared operation kernel, one selector language and one proposal-based transaction model. The same kernel serves the canvas, the chat and a CLI, so a drag, a typed command and an agent step are the same operation with the same name.

- **Five layers, one kernel.** L0 operations (insert a node, move a handle) and L1 measurements are the only code that touches geometry. L2 treatments (ink trap, round corner, chamfer), L3 font-wide jobs and L4 language intent all compile down to L0 operations.
- **Selectors are the bridge from language to geometry.** "Sharp corners 80 degrees or more" becomes `corner[concave][turn``Angle``>=80]`, a query the agent runs, counts and highlights before it changes anything.
- **Nothing lands without a proposal.** Every edit tool returns a proposal: a diff, a ghost preview on the canvas, check warnings and a one-line why. Accepting is one undo step, and accepting a subset (per glyph, per master) is allowed.
- **Code mode for composition.** When no treatment fits, the agent writes a short JavaScript script against the same SDK, run in a sandboxed Web Worker. The script can only emit operations into a proposal, so it gets the same preview, checks and undo as anything else.
- **Recipes are saved intent.** A plan that worked ("ink traps at 0.6 stem on concave corners turning 80 degrees or more") is saved as a named, parameterised recipe that can run live, like a Glyphs corner component, or be baked into the outline.

The ink-trap request in Kim's message is the reference case and is traced end to end in the language section.

Nouns follow the [Stemma lexicon](https://claude.ai/artifact/NkyTa6VNcfjKBbiSDQLD4S): Font, Glyph, Layer, Master, Path, Point, Segment, Corner, Junction, AnatomyPart (stem, bowl, serif) and Treatment (inkTrap, roundCorner). "Feature" is kept for OpenType features only.

## Design principles

Eight rules shape the API. The first five come from current guidance on tools for language-model agents; the last three come from how font editors already expose their models to scripts.

| Principle | What it means for Stemma | Source |
|---|---|---|
| Few tools, many operations | Expose about 12 tools to the model. The 60+ kernel operations are arguments to `edit`, not separate tools, so the model picks a verb once and an operation name inside it. | [Writing effective tools for agents](https://anthropic.com/engineering/writing-tools-for-agents) |
| Load tool detail on demand | Treatment and operation docs are listed by name and loaded only when the agent searches for them. Deferred loading cut tool context from about 77K to 8.7K tokens in Anthropic's tests. | [Advanced tool use](https://anthropic.com/engineering/advanced-tool-use) |
| Return high-signal, concise results | `find` returns a count, a per-glyph breakdown and a handle, not 400 coordinates. A `detail: 'concise' or 'full'` flag asks for more. | [Writing effective tools for agents](https://anthropic.com/engineering/writing-tools-for-agents) |
| Code for composition | Loops over glyphs and conditional logic run as a JavaScript script in a sandboxed Web Worker, so intermediate geometry never passes through the model's context. | [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) |
| Errors that teach | An error names the bad argument, the valid range and a corrected example call. | [Writing effective tools for agents](https://anthropic.com/engineering/writing-tools-for-agents) |
| Declare effects | Every tool carries MCP-style hints: read-only, destructive, idempotent. Stemma's own client trusts them because Stemma wrote them; third-party tools get the pessimistic defaults. | [MCP tool annotations](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/) |
| One object model for every caller | Glyphs and RoboFont give scripts the same font, glyph, layer, path and node objects the UI uses. Stemma does the same for the agent, the canvas and the CLI. | [fontParts contour API](https://fontparts.robotools.dev/en/stable/objectref/objects/contour.html) |
| Parametric treatments over baked edits | Glyphs corner components keep an ink trap or serif attached to a node and re-apply it when the outline changes. Stemma treatments can run the same way. | [Glyphs corner components](https://handbook.glyphsapp.com/components/corner/) |

Two rules are Stemma's own. Every edit is a proposal the person sees before it lands, as set out in the [Bezier path editor spec](https://claude.ai/artifact/1c6GzSCCxvzPB7x8k9L4Ss). And every tool has a CLI spelling, so a chat transcript is also a replayable script.

## Architecture: chat as a CLI plus harness

The chat is a shell and the agent is its operator. The harness holds session state the way a shell does: the current font, glyph, master and selection, named result sets (`$traps`, like shell variables) and a history log that replays as a script. The agent reads that state, calls tools, and every call has a typed CLI twin the person can also type, such as `stemma find 'corner[concave][turnAngle>=80]' --glyphs letters --masters all`.

_Diagram: Stemma agent architecture · 3 callers, 5 layers, 1 transaction path (see the live doc)._

Higher layers never touch geometry directly; each compiles to the layer below, and only L0 changes the model. Agent and CLI edits pass through a proposal before they land. Canvas drags call L0 directly and commit one undo step on release, as the Bezier spec already defines.

| Layer | Answers | Examples | Exposed to the model as |
|---|---|---|---|
| L0 Operations | "Change exactly this" | insertNode, moveHandle, setNodeType, reversePath | `edit` with a list of steps |
| L1 Query and measure | "Which ones, and how big" | corners by angle, junctions, stem widths, extremes, curvature | `find`, `inspect`, `measure` |
| L2 Treatments | "Apply this design move here" | inkTrap, roundCorner, chamfer, serif, addExtremes, balanceHandles | `apply` with a treatment name and params |
| L3 Font jobs | "Do it everywhere, safely" | run a treatment on 200 glyphs in 4 masters, sync metrics, rebuild composites | `apply` and `script` with glyph and master scope |
| L4 Intent | "What did the person mean" | resolve "ink-bleed wells" to inkTrap, pick the angle reading, choose params | the model itself, with `ask` and the lexicon |

### The session script

One script records every act in the session, whoever made it: the agent's tool calls, the person's typed commands, a pane's buttons and a canvas gesture (`src/agent/script.js`). Each act is its CLI line, and ahead of it go the view lines it reads, written only when the view changed since the last line: `scene`, `glyph`, `master`, `masters all|current` and `select --ids`. An `edit` line also names its glyph and master (`--glyph n --master Light`), so it replays on its own. A canvas drag is a `gesture` line with its steps; a failed act is a `# failed (agent): …` comment; a chat turn is bracketed by `# request: …` and `# end of request`, so a replay queues the same unknown words; a step that leaves the browser (opening a folder, an accepted export, a problem report) is a `# … (not replayed)` comment. An act that created glyphs comes after a `# ids K=01JF…, L=01JF…` line naming the ids it minted, and a replay gives each glyph the same id, unless a glyph in the replaying font already holds it (`docs/design/foundation-gaps.md`, "Deterministic ids"). The Changes tab shows the script and the Log says who made each edit. `test/script.test.js` replays a script mixed from every caller on a fresh session, and `node evals/agent-run.mjs --replay-runs evals/runs` replays every recorded live run (part of `npm run check`).

### Runtime: everything runs in the browser

Every tool is a JavaScript function in the app's own runtime. When the model calls a tool, the harness dispatches it in-process to the same SDK the canvas uses, so the only network hop is the model call itself.

| Where | Runs | Why there |
|---|---|---|
| Main thread | Font model, stable ids, proposals, history, SVG rendering, L0 steps and `find` on the glyph in view | Must stay inside the 4 ms frame budget from the Bezier spec, and these are small |
| Worker pool | Font-wide `find` and `measure`, the ink outline (path union), treatments across many glyphs, `render` grids on OffscreenCanvas | Heavy geometry that would drop frames; workers return steps and numbers, never a new model |
| One fresh worker per `script` run | Code mode | Isolation: no DOM, no network, a time and memory limit, and only the `stemma` SDK in scope |

- **Data to workers.** A worker gets a snapshot of the glyphs in scope as typed arrays of coordinates plus their ids, sent as transferables. It sends back L0 steps keyed by id, and the main thread turns them into a proposal. The model on the main thread is the only one that changes.
- **One registry.** Each tool and operation is declared once: a JS function, a JSON Schema for its arguments, and its effect hints. That registry builds the model's tool list, the CLI parser and `describe`'s docs, so the three cannot drift apart.
- **CLI in the chat box.** The command line is the chat input with a prefix (`/` or `>`), parsed by the same registry. It needs no shell.
- **Libraries.** Path booleans and curve fitting can use a pure-JS or WebAssembly library run inside a worker. They sit behind one interface: pure JS first, with WebAssembly benchmarked on the ink-outline pass.

## Addressing and selectors

The agent names things two ways: by stable id when it knows exactly what it means, and by selector when it means "every thing that matches". Selectors are the most important part of the API, because they are where language meets geometry.

### Ids and positions

- **Stable ids as paths.** `a/Bold/p2/n14` is node 14's stable id on path 2 of the Bold layer of glyph a. Ids survive edits (Bezier spec), so a selection or a proposal stays valid while the person keeps drawing. Master-independent ids (`a/*/p2/n14`) address the same point in every master.
- **Names print, ids hold.** The glyph and master parts of an address are names, because people and the model read them. A glyph's name is a label that `renameGlyph` changes; its id (`com.stemma.glyphId`, a ULID, given to every glyph when a font opens or an edit creates one) never changes. So a named set (`$c1`), the canvas highlight and an open proposal hold glyph and master ids, and print addresses from the font as it is now: a set made before a rename prints the new name, and a proposal commits to the renamed glyph instead of going stale. A match whose glyph was deleted drops out of its set, which reports how many as `missing`. Ids live in `src/core/ids.js`.
- **Positions on a segment.** A point on a curve is `segment + at`. `at` takes `{t: 0.5}` (Bezier parameter, what Glyphs calls path time), `{arc: 0.5}` (half the arc length, which is what a person means by "the middle"), `{extremum: 'x' | 'y'}`, `{inflection: 0}` or `{nearest: [x, y]}`. On a curved segment t 0.5 and arc 0.5 are usually different points, so "middle" defaults to arc and the proposal says so.
- **Handles, not lists.** `find` stores its result as a named set (`$traps`) in the session and returns the handle with a count. Later calls pass the handle, so 300 ids never pass through the model's context.

### Selector language

A selector has three parts: which glyphs, which masters, and which elements with which predicates. The CSS-like string is what people read and type; the tool also accepts the same thing as JSON, and always echoes back the parsed form plus a plain-English reading.

```
glyphs(letters, case=lower) / masters(all) >> corner[concave][turnAngle>=80]:at(junction)
```

| Part | Values | Notes |
|---|---|---|
| Glyph scope | `a,n,o` · `A-Z` · `letters` · `category=Letter` · `case=lower` · `subCategory=Lowercase` · `@selection` · `@current` | Glyph sets from the font's categories. Any other filter, or a value its scheme doesn't know, is refused with the filters it takes |
| Master scope | `all` · `Bold` · `@current` | Structural edits default to all masters. A step's `scope` overrides: `all` (every master; a master that cannot take it fails the edit), `this` (the step's master; for structural ops a one-master repair of nodes, handles, segments or paths, always proposed). Results list the master ids per step. |
| Elements | `node`, `handle`, `segment`, `path`, `corner`, `junction`, `extremum`, `inflection`, `anchor`, `component`, AnatomyPart tags (`stem`, `bowl`, `counter`, `serif`, `terminal`) | Corners, junctions and extrema are derived, not stored |
| Predicates | `[type=smooth]`, `[turnAngle>=80]`, `[cornerAngle<=100]`, `[concave]`, `[role=counter]` (one value per predicate), `[length<20]`, `[tension<0.55]`, `[near=baseline+-10]` | Units default to font units; `0.6stem`, `5%em` also parse |
| Relations | `>>` contains, `~` adjacent, `:at(junction)`, `:within(bowl)`, `:not(...)` | `:within` uses AnatomyPart tags, inferred then confirmed |

Angle terms follow the lexicon: `turnAngle` is the size of the turn from 0 to 180 degrees, `signedTurn` is the same turn signed from -180 to 180 (positive for convex), and `cornerAngle` is 180 minus the turn, the opening a person sees. "Sharp" means a turn of 85° or more, the font's `sharpCornerTurn`.

Words in an element or predicate resolve in the sense that slot allows: `:at(serif)` is the anatomy part, while `describe serif` is the serif treatment and lists the other sense. Several words in the element slot combine, so `sharp inside corners` reads as `corner[sharp][inside]`.

### The ink outline

Ink traps go where strokes meet, and in an overlapping-stroke design those junctions only exist after overlaps are removed. So L1 keeps a derived **ink outline**: the union of the layer's paths, computed in memory, never saved. Every corner on it maps back to a source segment and t, so a treatment found on the ink outline can be applied to the real paths, or attached as a live treatment at the intersection, as Glyphs does with corner components on extra nodes.

## Tool catalog

The model sees 31 tools (`src/tools/modelTools.js`); the table lists the main ones, and `describe` documents each. `test/replayAll.test.js` holds one replay case per tool and fails when a tool has none. Operation and treatment names are arguments, listed by `describe` and loaded on demand.

| Tool | Does | Effect | CLI spelling |
|---|---|---|---|
| `context` | Current font, glyph, master, selection, glyphs in view (`inView`), what "this" and "these" point at (`referents`), the screen around the canvas (`view`: scene, split, open pane, right tab, tool, modes on) and open proposals | read-only | `stemma status` |
| `metrics` | Advance width, sidebearings and outline bounds of any glyphs, per master | read-only | `stemma metrics o,v --master Bold` |
| `interpolate` | A glyph at designspace places (an axis location, a master or a named instance): weights, width, bounds, each contour's area against its masters | read-only | `stemma interpolate n wght=550` |
| `landmarks` | Which point of each master pairs with which point of the reference master, and the one-master steps (reversePath, setStartNode) that would fix a wrong start, direction or path order | read-only | `stemma landmarks n --reference Light` |
| `uses` | Which glyphs draw a glyph through components in one master, direct and nested, each route once, with the composed transform | read-only | `stemma uses o --master Light` |
| `find` | Runs a selector; returns a handle, count, per-glyph breakdown, the parsed reading; highlights matches on the canvas. A corner or node selector also lists the ink outline's junctions (`junctions`, path `ink`) | read-only | `stemma find '<selector>'` |
| `inspect` | Details for ids or a handle: coordinates, types, angles, tensions, AnatomyPart tags | read-only | `stemma inspect $traps --full` |
| `measure` | Stem widths, distances, overshoots, curvature, metrics, per master | read-only | `stemma measure stems n,o` |
| `anatomy` | Counters and straight stems of a glyph, per master, with widths and sides as addresses, and every segment as counter side or outer side; `--taper` and `--flat-tol` find tapered and traced stems | read-only | `stemma anatomy n --horizontal` |
| `edit` | A list of L0 steps on ids, in one proposal | proposes | `stemma edit insertNode a/Bold/p0/s3 --arc 0.5` |
| `apply` | An L2 treatment on a handle or selector, with params, scope and live or bake mode | proposes | `stemma apply inkTrap $traps --depth 0.6stem` |
| `script` | **Not built yet.** JavaScript against the SDK in a sandboxed Web Worker; can only emit steps into a proposal. Its own slice; until then no session tool or command stands in for it | proposes | `stemma run traps.``j``s --dry-run` (planned) |
| `render` | PNG or SVG of a glyph, a proposal's before and after, or a grid of glyphs, for the model to look at | read-only | `stemma render $p1 --grid` |
| `cuts` | Treatment targets of a glyph in one master: inside corners and junctions of the ink outline, and each placed treatment with whether it is drawn; `at` picks one at a point as a canvas click does, and refuses to guess between two. Added 12 December 2026 | read-only | `stemma cuts T --at 290,640` |
| `tune` | Changes some params of placed treatments (`set` merges into overrides, `clear` restores inheritance), after checking every master; refuses if any placement would not be drawn. Added 12 December 2026 | edits, or proposes with `preview` | `stemma tune t1 --depth 40 --clear aperture` |
| `check` | Compatibility, direction, extremes, handle triangle, tension, open paths, nodes just outside an overshoot zone (`outsideZone`), on ids or a proposal | read-only | `stemma check $p1` |
| `commit` | Accept a proposal whole or by glyph or master, or reject it | changes the font | `stemma accept $p1 --glyphs n,m` |
| `history` | Undo, redo, list, named checkpoints, restore | changes the font | `stemma undo`, `stemma checkpoint before-traps` |
| `describe` | Searches and documents operations, treatments, selectors, saved recipes | read-only | `stemma help inkTrap` |
| `skill` | Loads a skill (a short how-to guide) and makes it active for the request, limiting the tools to the ones it lists; or lists and matches skills. Added 11 December 2026; see [skills](skills.md) | read-only | `stemma skill ink-traps`, `stemma skills ink trap` |
| `writeSkill` | Drafts, checks and proposes a project skill (create, update, delete). Writes are always a proposal only the person saves; `commit` refuses them. Added 11 December 2026; see [skills](skills.md) | proposes a project change | `stemma writeskill draft`, `stemma writeskill {"action":"delete","name":"slab-serifs","why":"..."}` |
| `sample` | Saves, recalls and steps through named proof samples (view state, never an undo step), and compares a sample in the source with the exact bytes of the last build, named by SHA-256 digest: glyph, advance and offset per character, missing characters, and whether the build is stale or superseded; `trace` returns the Proof's simulated calt rows for a text (#69, added 12 December 2026; its CLI line is `scene trace`). Added 12 December 2026 (issue #86); see [the project folder](stemma-project-folder.md#proof-samples-and-exact-builds) | read-only | `stemma sample save EVE EVE --at "last E"`, `stemma sample compare EVE` |
| `derive` | Lists, sets, clears and previews derived italic recipes: a slanted sibling of a master or instance, built at export from a private copy, with glyph swaps. Set and clear are one undo step each (#60) and also answer with `restore`, the command that puts the recipe back. Added 12 December 2026 (issue #85); see [derived italics](stemma-project-folder.md#derived-italics) | changes the font (its export settings, never a drawing) | `stemma derive set Light --angle 9 --swap a=a.italic` |
| `project` | Saves, copies, lists and opens projects, starts a new family (`new`, refused over unsaved changes), reads what takes room (`storage`), proposes exports, and keeps checkpoints. Freeing room, deleting and dropping unsaved changes stay the person's (see "What only the person does"). `new` and `storage` added 13 December 2026 | changes the font | `stemma save`, `stemma new Brisa --upm 2048`, `stemma storage` |
| `view` | Changes what the canvas and the page show, as a click would: scene and split, line and occurrence, Proof text, gap, kerning and calt, glyph and master in view, selection, all-masters mode, zones, inspector, cut mode and a picked cut, and in the page the left pane, right tab, tool and zoom; `offer` puts a button in the chat for a step only the person's click can start (a file picker, a problem report). Never an undo step. Added 13 December 2026 | changes the view | `stemma view --scene proof --glyph n --master Bold --kerning off` |
| `words` | The unknown-word queue: the words no tool could resolve, waiting for the designer to teach or dismiss. Added 13 December 2026 | read-only | `stemma words`, `stemma words all` |
| `ticket` | Drafts a ticket of one of the kinds in `src/diag/ticketKinds.json` (bug, feature, question) from the kind's fields; the chat shows a card whose button opens the Report form filled in, and the person files it. Added 14 December 2026 | sends nothing | `stemma ticket {"kind":"feature","title":"…","fields":{…}}` |

`commit` and `history` are the only tools that change the drawings (`derive` changes only export settings), and the harness can require the person's click for `commit` while letting the agent call everything else freely.

### L0 operations, by namespace

Namespaces keep 60+ operations findable. The `path` and `node` names are exactly the 22 operations in the Bezier spec, so a gesture log replays as agent steps.

| Namespace | Operations |
|---|---|
| `node` | insertNode, insertNodeAtExtremum, deleteNodes, moveNodes, nudgeNodes, setNodeType, alignPoints |
| `handle` | moveHandle, balanceHandles, deleteHandles, addHandle |
| `segment` | lineToCurve, curveToLine, reshapeSegment, splitPath |
| `path` | openPathAtNode, connectEnds, closePath, setStartNode, reversePath, correctDirection, addExtremes, tidyPaths, addPath, deletePath, transformPoints |
| `glyph` | createGlyph, deleteGlyph, renameGlyph, setUnicodes (built, as font operations); duplicate, setCategory, decompose |
| `component`, `anchor` | add, move, remove, setAlignment; add, move, rename, remove |
| `metrics` | setSidebearings, setWidth, setMetricsKey (built); setZones, setGuide |
| `kerning` | setKerningPair, deleteKerningPair, transformKerning, setKerningGroup (built, as font operations) |
| `master`, `feature` | add, setAxis; editCode (feature means OpenType features only) |

### L1 measures

Measures return numbers with units and the master they came from: `cornerAngle`, `turnAngle`, `side` (convex or concave), `faces` (whether a segment looks onto a counter or the outside), `stemWidth` (by ray casting across the AnatomyPart), `curvature` at a point, `tension` per handle (Tunni ratio), `overshoot` against zones, `arcLength`, `bbox`, `area` and `direction`. Measures can be predicates in selectors, so anything the agent can measure it can also select by.

### L2 treatments

A treatment is a named, parametric design move with declared parameters, preconditions and a guarantee about master compatibility. Each one compiles to L0 steps, or attaches as a live treatment that re-runs when the outline changes.

| Treatment | Applies to | Key params |
|---|---|---|
| `inkTrap` | concave corners, junctions | depth, aperture, shape (notch, round, slot), bias |
| `roundCorner` | corners | radius, mode (circular or superellipse), visual compensation |
| `chamfer` | corners | length or angle |
| `cornerComponent` (built) | corners with straight sides, inside or outside | source (a profile glyph: one open path per master), scaleX, scaleY, fit (entry, exit, shared), pivot, reverse, mirror |
| `serif` (built) | stroke endings the designer has tagged | extend, thickness, bracket (0 is a slab), sides; corner components later |
| `addExtremes`, `harmonize`, `balanceHandles` | paths, segments | tolerance, target tension |
| `offset` | paths | distance, join, keep compatibility |

A treatment's signature, as `describe inkTrap` returns it:

```ts
inkTrap(target: Handle | Selector, params: {
  depth: Length;            // 40 | '0.6stem' | '4%em'; per master if an object
  aperture?: Length;        // opening width at the corner, default '0.35stem'
  shape?: 'notch' | 'round' | 'slot';   // default 'notch'
  bias?: number;            // -1..1, leans the trap toward the thinner stroke
  minCornerAngle?: number;  // skip corners more open than this
  mode?: 'live' | 'bake';   // default 'live'
}, scope?: { masters?: 'all' | MasterId[] }) => Proposal
```

## Transactions, preview and undo

Every write tool returns a proposal, and only `commit` changes the font. This extends the Bezier spec's `propose`, `accept` and `reject` from one glyph to whole-font jobs.

A proposal carries:

- **Steps.** The L0 steps it will run, grouped by glyph and master, plus the treatment and params that produced them, so it can be re-run or saved as a recipe.
- **A summary for the model.** Counts by glyph and master, skipped targets with the reason ("corner too open", "would cross another path"), and warnings from `check`. This is what returns to the model by default, not the steps.
- **A preview for the person.** The ghost outline in the canvas `#agent` layer with a before and after scrub, and for many glyphs a grid of changed glyphs, worst warnings first.
- **A base revision.** If the person edits a glyph while a proposal is open, the proposal rebases by stable id when it can and marks that glyph stale when it can't.
- **A why.** One line in the person's words, used as the undo label.

Rules:

1. **Partial accept.** `commit` takes the whole proposal or a subset by glyph, master or step, so "yes, but not the a" needs no new proposal. A subset that would leave a component without its base glyph (in any master) or in a loop is refused before anything changes: the error names the host, placement id, base, masters and the glyphs to include, and the proposal stays open. A component that was already broken before the proposal does not block it.
1. **One undo step per accept.** Undo is labelled with the why. A font job on 200 glyphs is still one undo step, and `history` can also undo it glyph by glyph.
1. **Checkpoints before big jobs.** The harness creates a named checkpoint before any proposal that touches more than 20 glyphs, so the person can restore the whole font in one move.
1. **Compatibility is part of the proposal.** A structural treatment either runs in every master with the same node structure or reports which masters it would break before accept, never after.
1. **Live or baked.** A live treatment is stored on the corner id with its params and re-applied on each change, like a Glyphs corner component; baking turns it into ordinary nodes. Export always bakes. A treatment whose target is gone stays attached and is reported: a bake that includes it is refused before any layer changes, and font export (and the .glyphs export, which draws treatments in) refuses the affected files unless the omission is explicit (`--omit-skipped`), in which case each one left out is named in the result.
1. **Auto-accept is narrow.** Only steps that keep geometry and are fully reversible, such as `correctDirection` and `setStartNode`, may skip the click, and only when the person turns that on. Delete, decompose, overlap removal, export and anything over the checkpoint threshold always wait.

Errors teach. A bad call returns what was wrong, the valid range and a corrected example, for instance: `insertNode: t=1.2 is outside 0..1. Segment a/Bold/p0/s3 runs from n7 to n9. To place a node halfway along its length use { at: { arc: 0.5 } }.`

## From language to tools

The agent turns a request into a small plan before it calls any write tool: a target selector, a treatment or step list, params with units, and a scope. Selectors make the plan checkable, because the agent can count and show what it is about to change before it changes it.

1. **Ground the words.** Map the person's terms to lexicon terms. "Ink-bleed wells" is an alt label of inkTrap; "sharp" means a small cornerAngle; "the bowl" is an AnatomyPart tag.
1. **Read the context.** `context` gives the current glyph, master, selection and the glyphs in view, and `referents` resolves "this" and "these" in a fixed order: the selection; the highlighted result of the last `find`; then the glyphs in view for "these" and the glyph in view for "this" or "it"; then something named earlier in the conversation. A noun in the request wins ("these letters" means glyphs even with points selected). The agent says the reading it took ("Taking 'these' as v, n and o") and goes on; an empty selection is never a reason to stop. A selection sent from the composer arrives as a note at the head of the message, listed by address.
1. **Read the screen when the words point at it.** "This pane", "what it flags" or "this tool" point at the screen, not the font; see "What the agent sees of the screen" below.
1. **Write and run the selector.** `find` returns a count, a per-glyph breakdown and the plain-English reading, and highlights matches on the canvas.
1. **Ask only when readings disagree.** If two readings select different sets, the agent asks once and shows the count for each reading. If they select the same set, it goes ahead and states the reading it used.
1. **Choose params from measurements.** Depth and radius come from `measure` (for example 0.6 of the local stem), not from guesses, and can differ per master.
1. **Propose and look.** `apply` or `edit` returns a proposal; the agent runs `check` and `render` and reads the result before showing it, fixing obvious misses first.
1. **Hand over.** The person sees the ghost preview, the counts, the skipped list and the why, and accepts all or part.
1. **Offer to keep it.** A plan that worked can be saved as a named recipe, re-runnable on new glyphs, or left attached as a live treatment.

### What the agent sees of the screen

The designer works in a scene (Letter, Line, Masters, Proof, Grid, Table, perhaps split), with a left pane open, a right tab showing, a canvas tool and some view modes on. The agent reads all of it, from the same lists that build the screen, so nothing is typed twice:

- **The manifest.** `src/ui/uiManifest.js` assembles every scene (`src/core/scenes.js`), rail pane (index.html's items and the panel host's `PANELS`), right tab (`src/ui/layout.js`), canvas tool (`TOOLS`, which also draws the palette) and view mode, each with an id, a label and a one-line title. Each pane also names the tools that read what it shows (`reads`: the Zones pane reads with `check`, Kerning with `kerning`), so "fix what this pane flags" becomes a call. The page hands the manifest to the session once (`canvas.setUi`); a new panel joins it with no other change.
- **Live state.** The page reports the pane, the tab and the tool as they change (`canvas.setUi`); the scene, split and modes are already session state. `context.view` returns them by id, and `describe("ui")` returns the manifest with what is showing now.
- **A view note per change.** The chat sends "[View when this message was sent] Scene: Letter (…). Left pane: Zones (…; read it with check). Right tab: Chat. Tool: Select." ahead of a message only when it differs from the newest note in the conversation, so an unchanged view costs no tokens and the history stays append-only.
- **Seeing and driving.** Since 13 December 2026 the agent can also change the view with `view` ("show me the Bold n in Proof"), as the CLI can with `view` and `scene`. A view change is never an undo step; it is a line in the session script, so a replay shows what the agent showed.

Outside the page (the CLI, tests) there is no manifest: `context.view` has the scene and modes only, and no note is sent.

### What only the person does

Every model tool has a CLI line, but not every CLI line has a model tool. A few steps cannot be undone, or speak for the designer, so only the person takes them; the agent names the command and the person runs it or clicks. Each is refused with a teaching error when the agent tries, and in the session script each is a comment (`# delete Atlas --permanently (deletes a project; not replayed)`), whether it was typed or clicked, so a replay never repeats it. Answering a question and confirming tags stay the person's own lines, since they replay safely.

| Step | Person's command | Why it stays theirs |
|---|---|---|
| Delete a project | `delete NAME [--permanently]` | Removes saved work; the agent's `project` has no delete. |
| Free storage | `storage free` | Empties the trash and unfinished copies for good. The agent reads `project` with `storage` only. |
| Drop unsaved changes | `open NAME --discard`, `new NAME --discard` | Loses edits that were never saved. The agent's `open` and `new` are refused over unsaved changes. |
| Answer a question card | `answer $q1 2 Depth=40 -- comment` | The answer is the designer's choice; the agent asks and ends its turn. |
| Accept an export | the export card's Accept | Writes files out of the editor. The agent's export is always a proposal. |
| Save a project skill | the skill proposal's Accept | `writeSkill` only proposes; `commit` refuses skill proposals. |
| Confirm anatomy tags | `accept $p` on an `anatomy --tag` proposal | Kim confirms tags once per glyph; the model's `commit` cannot confirm them. |
| File a ticket on GitHub | the Report form's Open GitHub issue | It speaks for the designer outside the editor. The agent's `ticket` only drafts. |
| Open files from disk | File menu (open folder, zip, .glyphs; link a folder) | Needs the browser's file picker, which only a person's click can open. |

`render` stays a CLI and canvas command with no model tool: the agent reads geometry through `inspect`, `measure` and `check`, and sees the canvas through the images the chat attaches, so an SVG string would cost tokens and show it nothing new.

### Worked example: ink traps on sharp corners

Request: "add ink-bleed wells to all sharp corners 80 deg or more". The font and every count below are illustrative.

```
> context()
  font: Stemma Grotesk · masters: Light, Bold · glyph in view: n · selection: none

> find("glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]")
  $traps · 92 corners in 41 glyphs · 2 masters, same set in both
  reading: inside corners where the outline turns 80° or more (opening of 100° or less)
  most: M 6, W 6, N 4, k 4, v 2, n 2 ...

> find("glyphs(all) / masters(all) >> corner[concave][cornerAngle>=80]")
  132 corners in 58 glyphs   (the other reading: an opening of 80° or more)
```

The two readings select different sets, so the agent asks one question with both counts: "Sharp corners 80° or more: corners that turn at least 80° (92 corners in 41 glyphs), or corners whose opening is at least 80° (132 in 58)?" The first is recommended, because ink traps belong at tight inside corners and the lexicon reads "sharp" that way.

```
> measure("stems", $traps, { per: "master" })
  local stem at traps: Light 38–44u · Bold 112–126u

> apply("inkTrap", $traps, { depth: "0.6stem", aperture: "0.35stem", shape: "notch", mode: "live" }, { masters: "all" })
  $p1 · 92 traps in 41 glyphs · +4 nodes per trap in every master (compatible)
  skipped 3: "v" bottom in Light, trap would cut through the stroke (stem 38u, depth 23u, crotch 18u)
  warnings: 2 handle-triangle in "W"

> render($p1, { grid: true, worst: 12 })      // the agent looks before showing
> check($p1)
```

The person sees the grid, scrubs a few glyphs, and accepts all but "W": `commit($p1, { exceptGlyphs: ["W"] })`. That is one undo step labelled "Ink traps at 0.6 stem on inside corners turning 80° or more". The agent then offers to save it as the recipe `inkTraps.sharpInside` and to fix the "W" triangles.

### Across the range of abstraction

| Request | Layer | Calls |
|---|---|---|
| "Add a point here" (with a click) | L0 | `edit([{ op: 'insertNode', segment: <hit>, at: { nearest: [x, y] } }])` |
| "Add a point in the middle of this curve" | L0 | `edit([{ op: 'insertNode', segment: @selection, at: { arc: 0.5 } }])`; states that arc-length middle was used, not t 0.5 |
| "Make that corner smooth" | L0 | `edit([{ op: 'setNodeType', ids: @selection, type: 'smooth' }])`, all masters |
| "Which handles are too slack in the o?" | L1 | `find("o / all >> handle[tension<0.55]")`, highlighted, no edit |
| "Round all outside corners by 8 units" | L2 | `find` convex corners, `apply('roundCorner', $c, { radius: 8 })` |
| "Add ink-bleed wells to all sharp corners 80 deg or more" | L2 and L3 | the trace above |
| "Make the Bold stems 4 units heavier, but keep the counters" | L3 | `measure` stems, `script` offsets stems by AnatomyPart and checks counter widths, one proposal |
| "Make it feel more like a newspaper face" | L4 | no edit yet: the agent asks what to change, or proposes a short plan of treatments (ink traps, lower contrast, wider apertures) for the person to pick from |

## Doors: the binary, MCP and WebMCP

The chat is one door to the session. Three more are built, each a thin adapter that runs every act through the same session, the same command lines or model tools, and the same caller policy (`src/core/policy.js`). A door decides nothing: it names its surface (`src/surfaces/manifests/`) and the caller its acts run as, and the kernel does the rest.

| Door | Where | Surface | Caller | What it speaks |
| --- | --- | --- | --- | --- |
| The `stemma` binary | `bin/stemma.mjs`, `bin/host.mjs` | `claude-code` | `shell` | Command lines, from `-e`, `--script`, stdin or a prompt |
| MCP server | `stemma mcp FOLDER.stemma`, `src/doors/mcp.js` | `mcp` | `mcp` | `tools/list` and `tools/call` over stdio, the model tools as they are |
| WebMCP | `src/doors/webmcp.js`, wired in `src/app.js` | `web` (the tab's realm) | `web` | The page's tools registered on the browser's WebMCP manager |

**The folder.** The binary and the MCP server open a `.stemma` folder on disk the way the app opens a linked folder: the folder is read into a project store in memory and opened linked, so the files as read are the baseline, and a save writes only the files Stemma changed. A save that finds a file changed on disk since it was read (the app saved, git checked out) writes nothing at all, and the session refuses to save again until the folder is reopened; the app instead writes the rest and reports the conflict. A missing folder is made with `--new "Family"` or `--from` a UFO, a designspace's folder, a `.glyphs` file, a `.glyphspackage` or a `.stemma.zip`. A made folder is written when it is made; after that nothing is written until a `save` line (or `--save`). The folder is the session's one project, so the host refuses the lines that would move the session to a project in memory that no save writes (`open`, `new`, `save --as`, `delete`, `storage free`); to work on another folder, run the binary on it. An export writes its files into `--out` (default the current folder). The folder adapter refuses a path or a link that leaves the folder.

**What each caller may do.** The shell is the designer at a keyboard: its row is all direct, and its lines are the same lines a person types in the app. An MCP client and a web page only propose: every edit, of any size, comes back as `$p1`, `$p2`…, and the font is unchanged until the designer accepts. They may read anything, list the history, reject their own proposals and save (which writes the open proposals into `proposals/`, so the designer reviews them in the app or with `stemma FOLDER -e accept -e save`). They may not accept a proposal, undo or redo, reject a proposal the designer or another caller made, offer anyone else's proposal as a variant of a question (or relabel their own: variants keep their proposal's why), or open, start or copy a project; a web page is also refused the ops in `alwaysPropose` and export. Who may land changes is read from the table (`landsChanges` in `src/agent/commitTools.js`: a caller whose row proposes even a small edit), not from a list of callers. The person-only steps in the table above stay the person's in every door, because a door's tool call reaches `project` as a tool call, never as a typed line. The MCP server offers no "run a command line" tool for the same reason: a command line runs as the person.

**Replay.** A held act of any caller is written after a `# by agent`, `# by mcp` or `# by web` line, so a replay, which runs as the person, holds it again. That makes the saved script format 3: a format 2 reader would take `# by mcp` for a plain comment and apply the act directly.

**MCP protocol.** Both eras are served, so any host connects: the modern revision (2026-07-28), where each request names its version in `_meta` and `server/discover` says what the server is, and the legacy revisions (2025-11-25 and two before it), which `initialize` first. An unsupported version gets error -32022 with the versions served. Annotations come from each tool's effect (`read-only` is `readOnlyHint`, `changes the font` is `destructiveHint`); a host treats them as hints. Calls run one at a time in arrival order, since the held mark compares the open proposals before and after a call. One server process is one session, so `$c` and `$p` handles last as long as it does, the explicit handles the spec recommends for stateful tools.

**WebMCP.** Where the browser has the draft API, on a secure origin, the page registers every model tool with its description, input schema, an output schema (`{ isError, content, cli }`) and `readOnlyHint` or `consequentialHint`. It takes the 14 December 2026 draft's `toolManager.registerTool({ name, naturalLanguageProperties, execute })` and an older draft's flat `modelContext.registerTool`. The designer watches the proposals appear on the canvas and accepts them there. A JavaScript realm has one active surface, so the tab stays `web`; the caller, not the surface, tells a web page's call from the designer's. Which browsers ship WebMCP is unverified.

## Sources

Each source was opened again on 11 December 2026. "Checked" means the page loaded and still says what this doc takes from it; "not rechecked" means the page could not be opened from Stemma's build environment that day, so the note keeps its earlier reading and should be checked again.

- [Writing effective tools for agents](https://anthropic.com/engineering/writing-tools-for-agents), Anthropic: consolidation, namespacing, concise responses (a `response_format` of concise or detailed), actionable errors, evaluation. Checked 11 December 2026.
- [Advanced tool use](https://anthropic.com/engineering/advanced-tool-use), Anthropic: tool search with deferred loading (`defer_loading`, about 77K tokens of tool context down to about 8.7K in its example), programmatic tool calling, tool use examples. Checked 11 December 2026.
- [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp), Anthropic: tools as a code API, filtering data before it reaches the model. Checked 11 December 2026.
- [Tool annotations](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/), Model Context Protocol blog: readOnly, destructive, idempotent and openWorld hints, their defaults, and that a hint from an untrusted server should not be acted on. Checked 11 December 2026.
- [Contour object](https://fontparts.robotools.dev/en/stable/objectref/objects/contour.html), fontParts: the scripting object model shared by RoboFont and other editors. The published page could not be opened; its source, [contour.rst in robotools/fontParts](https://github.com/robotools/fontParts/blob/master/documentation/source/objectref/objects/contour.rst), was read instead. Checked 11 December 2026.
- [Corner components](https://handbook.glyphsapp.com/components/corner/), Glyphs Handbook: parametric serifs and ink traps attached to nodes, alignment modes, extra nodes at intersections. Not rechecked on 11 December 2026 (handbook.glyphsapp.com is not reachable from the build environment); the [Glyphs study](glyphs-study.md) lists it among sources checked on 11 December 2026.
- [Ink traps and pals](https://tosche.net/blog/ink-traps-and-pals), Toshi Omagari: where ink traps go and how deep they can be before strokes break. Not rechecked on 11 December 2026 (tosche.net is not reachable from the build environment).
- [Stemma Bezier path editor spec](https://claude.ai/artifact/1c6GzSCCxvzPB7x8k9L4Ss), [Glyphs study for Stemma](https://claude.ai/artifact/6V18yvyABXMcUy8xxdH4er) and [Stemma lexicon](https://claude.ai/artifact/NkyTa6VNcfjKBbiSDQLD4S): the project's own model, operations and terms; their repo copies are [bezier-editor-spec.md](bezier-editor-spec.md), [glyphs-study.md](glyphs-study.md) and [lexicon-taxonomy-ontology.md](lexicon-taxonomy-ontology.md). All three live docs were found on 11 December 2026.
- [MCP specification, revision 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning): versioning and the dual-era server, [server/discover](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) and [tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) (tools/list, tools/call, `resultType`, tool execution errors, stateful tools as explicit handles). Checked 15 December 2026.
- [WebMCP, Draft Community Group Report, 14 December 2026](https://webmachinelearning.github.io/webmcp/), Web Machine Learning Community Group, not a W3C Standard: `ToolManager.registerTool`, `naturalLanguageProperties` with a required `outputSchema`, the `readOnlyHint` and `consequentialHint` annotations, an `AbortSignal` to unregister, secure contexts only. Checked 15 December 2026.

## Decisions

Kim Granlund decided these on 11 December 2026.

- **2026-12-11. Path booleans:** they sit behind one interface. Start with a pure JS library, then benchmark WebAssembly on the 200-glyph ink-outline pass.
- **2026-12-11. Autonomy:** the agent edits directly, with undo. Above the review threshold it proposes changes for you to accept.
- **2026-12-11. Treatments:** they are live by default.
- **2026-12-11. Anatomy tags:** the agent infers them from geometry, and the person confirms them once per glyph.
- **2026-12-11. Review threshold:** 20 glyphs to start, tuned later.
- **2026-12-11. Test set:** about 50 requests across the five layers, each with a geometric check. It is built with the prototype and runs on every API change.

Added on 11 December 2026, with Kim's approval of the glyph creation plan ([glyph creation](glyph-creation.md)):

- **2026-12-11. Font operations:** glyph operations are registry operations with `scope: 'font'`. They run on the font, always in every master, and an edit can mix them with layer operations as one undo step. A step with no glyph runs on the glyph its edit created last.
- **2026-12-11. A `draw` tool:** the model gains one tool, `draw`, which measures the font and draws a whole letter from a skeleton in every master. It compiles to L0 steps run as one `edit`, so it adds a verb, not a new kind of change.

Added on 11 December 2026, bringing in the prototype's knowledge (plan reviewed by a second model before building):

- **2026-12-11. Anatomy is its own read-only tool.** Stems and counters are lists, not one number per id, so they come from `anatomy` rather than `measure`. `stemWidth` stays planned until a `stem` selector element exists. The detectors are ports of `geom.counters` and `geom.stems` in stemma-prototype (`docs/guides/anatomy-detectors.md`, commit 505cec7, read 11 December 2026), and take the italic angle in UFO's sign, the opposite of `geom.py`'s.
- **2026-12-11. Contracts are tests.** An operation with a `kb` link to a prototype operation concept must keep that concept's unconditional invariants; `test/contracts.test.js` checks them and lists any real difference in a deviations table with its reason. None was found.

Added on 11 December 2026, fixing what the agent evals found (plan reviewed by a second model before building):

- **2026-12-11. `faces` reads which side of a stroke is the counter side.** The n is one contour, so contour roles can't tell the curve under its arch from the curve over it. `faces` is computed from the glyph's white space: cells of the bounding box with ink on at least three of their four sides join into regions, and a region of at least 4% of the box and 15% of the largest region is a counter. Two sides of ink (the white over an h's arch, between ascender and shoulder) or a small notch (where the n's arch meets its stem) stay outside. A segment with ink on both sides faces nothing. It is lazy and cached per layer, never computed on every edit.
- **2026-12-11. `metrics` is its own read-only tool.** Spacing numbers of any glyph and master, so a question about a glyph off screen needs no change of view. Width means the advance width.
- **2026-12-11. 20 model calls per request,** with a note in the tool results two calls before the limit. The note stays in the history (editing an earlier message would break the thinking blocks bound to it), and says "for this request".
- **2026-12-11. `describe` knows the tools** (`describe("draw")`) and the skeleton format (`describe("skeleton")`).

- **2026-12-11. "This" and "these" fall back to what is in view.** With nothing selected, "these" means the glyphs in view and "this" the glyph in view, after the selection and a highlighted find result; the agent states its reading and proceeds. Kim asked for it after the agent stopped on "how would you transform these to be serifs?" with v n o in view. A live run at medium effort passed 4 of 4 new cases twice; main passed 2 of 4 (`evals/runs/2026-12-11-deictic-*.json`).
- **2026-12-11. The selection is chat context, and the designer can take it off.** The note goes in the user message itself (after the skill catalog, before the request), so the history stays append-only and replays as sent; a message without a note was sent with nothing attached.
- **2026-12-14. `stems()` takes a taper (#316).** A calligraphic stem narrows along its length, so its sides converge. With `taper` in degrees (0 by default), sides antiparallel within `angleTol + taper` pair up; the axis is their bisector, the width is read across it at the middle of their overlap, and each stem reports its `taper`. At 0 the detector is still the prototype's `geom.stems`, which the parity tests check. On a traced outline the larger factor is `flatTol`: a traced side bends by about the trace's tolerance, so a 1-unit `flatTol` finds no stems on the traced Lubalin H, and a `flatTol` of 6 finds its stems. The `anatomy` tool passes neither yet: a new argument changes the tool list and needs a fresh keyed eval run (X10), so it is a follow-up (done the same day; see below). With taper on, the pieces of one stem cut by a crossbar group by line, not width: they share one side and their other sides are collinear, since a tapered stem's pieces meet at different widths (review of PR 317).
- **2026-12-14. The `anatomy` tool passes `taper` and `flatTol` (#316 follow-up, from PR 317).** `anatomy I --taper 6` (model: `taper: 6`) pairs converging sides as one stem, which reports its `taper` in degrees; `anatomy l --flat-tol 6` (model: `flatTol: 6`) lets a side bend 6 units and still count as straight, as a traced outline's sides do. Both default to the detector's own (0 and 1), so a call without them reads as before. A value below 0, above 45 degrees of taper or above 100 units of tolerance, or not a number, is refused with the range, and so is a bare `--taper`. The options change which stems are listed, never which endings are: endings are read against the stems the defaults find, as `--tag` proposes them, so `tag` with either option is refused (review of PR 337). The tool's description was shortened to keep the tool list within its X4 budget. The change to the tool list comes with a fresh live run (`evals/runs/`), and with geometric cases and two agent cases in a new `anatomy` category whose stems are found only with these options.
- **2026-12-11. Endings are inferred, not tagged.** `anatomy` reports square endings with `confirmed: false`. Tagging them (Kim confirms once per glyph) and the add-serif treatment are separate work.
- **2026-12-11. Ending tags are the designer's, and serifs go on them.** Kim picked this work from the follow-ups of the chat fixes. Ending tags are stored on the glyph by segment id (`glyph.anatomy.endings`, saved as `com.stemma.anatomy` in the default master's glif), because ids match across compatible masters; each tag keeps its two corner nodes and a part (terminal by default). `tagEndings` is a font operation in a new `anatomy` namespace, and any edit with it is a proposal only the person accepts: the Confirm button or the CLI's `accept` pass `byPerson`, and `commit` refuses it, so neither the model nor a replayed transcript confirms tags. This is the settled rule that the agent infers anatomy and Kim confirms it once per glyph. `apply serif` on a glyph with no tags puts the inferred tags and the serifs in one proposal; once confirmed, serif edits apply directly. `anatomy --tag` proposes tags alone. In selectors, ending words enumerate segments (`n >> ending` gives s3, s12, s21), and point tags read the same glyph tags.
- **2026-12-11. The serif is a live L2 treatment on an ending.** A target `{ ending: 's3' }` joins node and junction targets. The ending's two corners keep their ids and move out to the serif's outer corners; new nodes are the serif's inner corners and, with a bracket, two tangent nodes and a cubic per side. A serif that fails in any master (it would run into other ink, the stroke side is too short, the bracket outreaches the serif) is skipped in every master, as ink traps are, so masters stay compatible. Corner components (Glyphs `_corner.` parts) remain the planned second way to draw one.
- **2026-12-12. Glyphs are held by id, printed by name.** Kim approved the cleanup that starts with stable ids for glyphs and masters. Result sets, the find highlight and open proposals hold glyph and master ids and print current names; every glyph gets an id when a session opens a font or an edit creates one, not inside an operation, so operations stay deterministic and a transcript still replays. Addresses keep their readable form (`n/Bold/p1/n4`) as input and output. The undo stack stays keyed by name, because it is linear: an entry is only undone after every later entry, renames included. Scored against the [code rubric](https://claude.ai/artifact/776jwKuDJ5cdP2HFfRPsxG) (I1, I2).
- **2026-12-12. Op names follow one pattern, and old names keep working for one release.** Slice 4 of the code rubric. Every op is a verbNoun from one verb list (Glyphs' own words where it has them: nudge, tidy, transform), arguments say `id` or `ids` and let the op name say what kind, and `remove` is kept for Remove Overlap only. Renamed: nudge to nudgeNodes, retract to deleteHandles (handleIds to ids), pullOut to addHandle (nodeId to id), split to splitPath, breakAt to openPathAtNode, tidy to tidyPaths, transform to transformPoints, and removeComponent, removeGlyphAxis and removeSmartLayer to delete. An old name, and its old argument names, still work for one release: the step's result carries a `renamed` warning that names the new spelling, as Kim chose on 12 December 2026. Every add, insert, create or attach op names its `inverse`. addPath now runs in every master, as structural edits do; x and y may be given per master, and a step that names one master adds the path there only, so drawing one master at a time still works. The CLI gains `project` (save, list, open, export, checkpoint, checkpoints, restore) and spells `writeSkill` as the tool does; commands are read in any case.
- **2026-12-12. Each folder has one job, and the layers check says who may import whom.** Slice 5 of the code rubric. File syntaxes with no model (XML, plist, designspace axis mapping, UFO file names) moved from `store/` to `src/formats/`; the model's tool list and the CLI command table moved from `agent/` to `src/tools/`, so the agent, the skills, the CLI and ⌘K read one copy; the File menu moved from `store/` to `ui/`; the scenes moved from `canvas/` to `core/`; treatment ops moved from `ops/` to `treatments/`, and `ops/index.js` composes the registry from both; `.glyphs` import and export live in `store/glyphsApp/`. `tunni` moved to `core/geometry.js`, `defaultMasterOf` to `core/model.js`, `mapToDesign` to `formats/designspace.js` and the export format list to `export/formats.js`, each to the lowest folder that uses it. `MAY_IMPORT` in `scripts/lint/checks.mjs` gains `formats` and `tools`; six old cross-layer imports (agent to canvas, export to store, measure to ops, skills to agent, ui to canvas, DOM in store) are gone.
- **2026-12-12. Kerning and spacing links go through the registry.** For #73 and #71. Kerning edits are font operations (`setKerningPair`, `deleteKerningPair`, `setKerningGroup`) whose result carries every changed glyph pair per master; the session counts changed pairs against the same review threshold as glyphs (20). One precedence function (`src/core/kerning.js`) serves the `kerning` read tool, the edit preview and the export. Spacing links are set with `setMetricsKey` and applied by `spacing refresh`, which emits ordinary `setSidebearings` steps as one edit, so no second path changes geometry. The panels for both wait for the Solid 2.0 move.
- **2026-12-12. Placed treatments are picked and tuned, not re-applied** (GitHub #83). A treatment target is a junction or node of the ink outline, or a placed treatment on it; the canvas's treatment editing mode (J) and the `cuts` tool read the same list (`src/treatments/targets.js`) and pick in font units, so the same point picks the same target at any zoom, and two candidates under the pointer come back as ambiguous rather than the nearest. `tune` goes through a new L0 operation, `setTreatmentParams`, which merges `set` into the stored overrides and deletes `clear`ed keys, so a depth-only change leaves the shape and every other override alone. A patch that would leave any placement undrawn in any master is refused whole, with the master and reason, and placements that were already undrawn are reported as invalidated: the alternative, skipping the failing master, would make that master's placement silently differ. The treatment panel waits for the Solid move; the canvas marks are SVG in `#selection`.
- **2026-12-12. Corner components are a live treatment that reads another glyph** (GitHub #84). A placement stores its profile glyph's id, its own scales and its fit mode. The fitting is: translate the pivot to the corner, scale in the profile's frame, rotate so the ends point along their sides (shared fit splits the error equally), then project each end onto its finite side and move its handle with it. The live cache is keyed on the profile's layer as well as the host's, and `treatmentEnv` carries the font's current glyphs, so a profile edit redraws every host without touching it. That is the cache bug the issue names. Undo and reopen recompute because the key is the layer object itself; an open proposal's ghost shows only the glyphs it edits, not the hosts of an edited profile. Baking a corner component always asks for review. Handedness is checked, not guessed: a profile drawn for an outside corner is refused on an inside one until `mirror` is set, and a reversed traversal until `reverse` is set. Built without #62's `componentUses`: the export reads profile glyphs from the treatments directly, which is the only dependency query this slice needs. How Glyphs places its `_corner.` components was not checked against its handbook here (glyphsapp.com is not reachable from this environment), so the fitting rules are Stemma's own.
- **2026-12-12. A step can name its master scope (#61); Kim confirmed the one-master exception on 12 December 2026.** `scope: "this"` keeps a structural step in one master, as an explicit exception to "structural edits always run in every master". It is allowed only for node, handle, segment and path operations (a repair), and it always comes back as a proposal so the compatibility warning is seen before accepting. Components, shapes, treatments, smart axes and anatomy tags keep running in every master. `scope: "all"` fails the whole edit when any master cannot take the step or lacks a point it names, rather than skipping that master with a warning. Leaving the scope out keeps each operation's default.
- **2026-12-12. A junction treatment whose crossing count changed is ambiguous, not moved** (GitHub #98). Repeat crossings of one segment pair get the junction id `nxAxB`, then `nxAxB_1`, `nxAxB_2` by their order along the first segment (`src/pathops/js/boolean.js`), so adding a crossing before the trapped one hands its id to the new crossing. `attachTreatment` now stores `crossings`, the number of crossings of that segment pair on the ink outline when it was attached (refreshed when it is attached again; the op computes it, so the arguments are unchanged), and `liveLayer` skips the treatment with `ambiguous: true` when the number differs: it is reported by `cuts`, the Cuts pane, bake and export exactly as a lost target is, and listed with no position, so the canvas never marks it at the new crossing. Nothing picks another crossing by proximity. The group is the segment pair, read from the ink outline's source map rather than parsed from the id. Limits: one crossing leaving while another arrives keeps the count and is not caught, and treatments saved before this change carry no count and behave as before.
- **2026-12-12. An operation that names a point or path the layer does not have is refused whole.** `edit moveNodes ids=n999 dx=7 dy=0` used to report `applied: true`, change nothing and leave an empty undo step; `nudgeNodes`, `transformPoints` (with `ids`), and `addExtremes` and `tidyPaths` (with `paths`) did the same, and `deleteNodes` and `setNodeType` did so with a warning. All seven now fail with `no point n999 on this layer` (or `no path p99 on this layer`), listing every missing id, and nothing moves: a call that mixes known and unknown ids moves none of them, so the agent and a replayed transcript learn at once that an id is stale. An id of the wrong kind that does exist (a handle given to `deleteNodes` or `setNodeType`) is still a warning. In a font with several masters the usual rule applies: a step that runs in every master (a structural step, or a move with All masters on) skips a master that lacks one of the points with a `skippedMaster` warning, so that master keeps all its points where they were, and it fails whole with `scope: "all"` or when no master has them. `moveNodes` runs on every pointer move, so its check is a count kept in the pass it already makes; the canvas passes only selected ids that are points on the layer, and `edit` with no `ids` takes the selected points the same way, so a selection that holds an anchor, or an id an undo removed, moves the points that remain rather than failing. Known gap: an empty `paths` list is accepted.
- **2026-12-12. Treatments refuse a target or id that is not there.** `attachTreatment` used to store a new treatment on a node, stroke ending or junction the layer does not have, in every master, with no warning; it drew nothing and reported success. It now fails with `no node n999 on this layer` (a handle is not a node), `no segment s999 on this layer` or `no junction nx98x99 where this layer's outlines cross`. A junction id that removeOverlap has turned into an ordinary node still takes a trap, on that node. In a font with several masters, a master that lacks the target is skipped with a `skippedMaster` warning, so the treatment is stored only where it can be drawn (it used to be stored everywhere and reported lost). Attaching again to a target that already carries that treatment still replaces its params, so a treatment whose target was lost can be settled as before. `bakeTreatments` with `ids` fails whole when any id is not a treatment on the layer, listing the ones there are, in the words `setTreatmentParams` uses (`detachTreatment` still removes the ids it finds and warns about the rest); with no `ids`, a layer with nothing to bake is still a warning, because export always bakes, and so is a smart layer, which never holds treatments. `forAllMasters` no longer looks for a `missing` warning under `scope: "all"`: no operation emits one since the change above, and a failing master already fails the step.

Next step: prototype `find`, `apply('inkTrap')` and the proposal grid on a two-master test font, and run the ink-trap request end to end.

Added on 12 December 2026, for GitHub issue #68 (designspace scrubbing; the slider and the Masters/Proof comparison wait for the Solid 2.0 move):

- **2026-12-11. One way to draw a location.** Axes, named instances, user-to-design mapping and place names (`resolveLocation`) live in `src/formats/designspace.js` (moved from `src/export/sources.js`; the agent reads them through `src/store/ufo.js`). Blending a glyph at a location lives in `src/core/interpolate.js` (`glyphAt`, `mastersAt`, `glyphAtPlaces`), which export now calls too, so the canvas, the agent, the workers and the binaries draw a location the same way. Export keeps its own collapse guard (#58) on top.
- **2026-12-11. `interpolate` is its own read-only tool.** It reports a glyph at any axis location, master or instance in user coordinates, and lists contours whose area falls near 0 between masters that all draw them (`collapsed`). It changes nothing and runs in the worker pool when there is one; `latestOnly` drops a worker reply that a newer slider position has overtaken.

Added on 12 December 2026, for GitHub issue #65 (landmarks across masters; the Masters scene inspector waits for the Solid 2.0 move):

- **2026-12-11. `landmarks` reports, it does not repair.** For each master and path it finds the start node and direction that fit the reference master's shape best (each path scaled to its own node box, so weights still compare) and names the steps that would repair that one master. A tie, an open path, a differing point count or a path order mismatch gets no repair. Applying a repair in one master waits for the explicit master scope of issue #61 (decision 3, recommended yes, labelled), and remapping point ids to the reference waits for the id refactor's contract for local ids; until then the report's `pairsAfter` shows the bijection a repair would need.

Added on 12 December 2026, after Kim allowed one-master structural edits as an explicit opt-in (batch question 3, built in #107):

- **2026-12-11. A landmarks repair is an edit.** Each repair `landmarks` offers is a list of edit steps with `glyph`, `master` and `scope: "this"`, and the result's `cli` gives the matching `edit` line, so the agent passes them to `edit` unchanged and a transcript replays them. `edit` always proposes a one-master structural change, so the designer sees the compatibility warning and accepts it; undo restores the old start. Point ids still follow their points, so after a repair a master's ids differ from the reference's until the id refactor remaps them (`pairsAfter` is that bijection).

Added on 12 December 2026, for GitHub issue #85 (the derive model tool):

- **2026-12-11. The agent sets derived italic recipes directly, with a restore line instead of undo.** A recipe changes what export builds, never a drawing, and every export is still a proposal the person accepts, so nothing leaves the editor on the agent's word. `derive set` and `derive clear` answer with `restore`: the exact command that puts the recipe back (`derive clear Light` when there was none). Since #60 (12 December 2026) they are also one undo step each, through the `setDerivedStyle` op. The preview leaves out the Italic pane's SVGs and gives the slanted points.

Added on 12 December 2026, after the operation list outgrew the tool result cap:

- **2026-12-11. `describe()` with no argument is a compact index.** It groups operations by namespace and gives each one the first sentence of its summary, plus the tool names; `describe(<operation>)` still returns the whole summary, arguments and an example. The full list had reached 15,732 characters against the 16,000-character result cap, so the next operation would have been cut mid-JSON. The index is about 9,500 characters, and `test/modelTools.test.js` fails once it passes three quarters of the cap, well before anything is cut.

- **2026-12-12. The .glyphs export refuses skipped treatments too.** The .glyphs and .glyphspackage writer draws live treatments into the outlines, as the canvas does, but dropped a treatment it could not draw without a word. It now collects those the same way the font builds do (#59) and goes through the same `skippedTreatments` check: the export is refused with each treatment named and the ways to recover, unless `--omit-skipped` asks for it, in which case each one left out is named in the export's notes. The project still saves.
- **2026-12-12. `find` and `apply` read a corner selector alike (GitHub #191).** In the hands-on test, Work Sans `n` (one path whose arch runs into the stem) gave `find n / all >> corner[concave][sharp]` 0 and `apply inkTrap` on the same selector 1 trap, because apply reads the ink outline and find read only the drawn path. Of the two fixes the issue named, `find` now lists the junctions: a corner or node selector also runs on each layer's ink outline and adds the matching corners where paths cross, addressed `glyph/master/ink/nxAxB`, counted in `count` and in `junctions`, with a note that `edit` cannot move them. The other fix, making `apply` take only what `find` returned and send junctions to `cuts`, was not chosen: junctions are what ink traps are for in an overlapping design, so a selector should keep reaching them. A drawn corner that an overlap covers still matches in `find`, since it is a drawn node a person can edit, and `apply` lists it under `skipped` with the reason, so find's count equals apply's traps plus those skipped. `find` in one glyph now goes through the same job as a font-wide find (inline, with no worker), so both answer alike. The canvas highlight still marks drawn points only; junctions show in the treatment editing mode (J). Whatever turns a set into points takes drawn points only: `select` selects the drawn matches and says how many junctions it left out (`junctionsNotSelected`), and `inspect`, `measure` and ids resolved from a set skip addresses on the `ink` path (`isInkAddress` in `src/core/model.js`). Eval `treat-self-overlap-find-matches-apply` and `test/cuts.test.js` cover it.
- **2026-12-13. The agent sees the screen around the canvas.** Kim asked whether the chat had the app's UI context. It had the font, the selection and what is in view, but not the scene, the open pane, the right tab, the tool or the modes, and no list of what the screen holds. The manifest is assembled at runtime from the lists that build the screen, not generated into a file, so a new panel reaches the agent with no build step and nothing to fall out of step; the page reports pane, tab and tool through `canvas.setUi`, which is a view record (no op, no undo, no emit). The view note goes only when the view changed, to keep tokens and the append-only history. Driving the view (opening a pane, switching scene or tool from chat) is left for a later slice. The eval `view-zones-pane-flag` opens the Zones pane on an n with one node above the x-height zone and its outer path reversed, and asks "Fix what this pane flags.": the node must come back into the zone and the direction, which the pane does not show, must stay. A live run at medium effort passed 3 of 3 with this change and 0 of 3 on main, which also reversed the path in both masters (`evals/runs/2026-12-13-ui-context-*.json`); 13 selection, deictic and metrics cases still pass.
- **2026-12-13. One session script for every caller, with the view each act reads.** Kim asked for a review of whether the chat agent can operate the app like a CLI, and chose all ten fixes from it. The review found that a transcript did not replay: the agent's `edit` on the o replayed onto the n, because the script held only the agent's calls and none of the view they read, and the person's pane buttons and drags were not in it at all. Now every act goes through the session (`session.act` for panes, `runCommand` for typed lines, `commitSteps` for gestures, `dispatch` for the agent) and lands in one script with the view lines diffed in ahead of it; `edit` lines are pinned to a glyph and master. Writing the view as diffed lines, rather than pinning every command, keeps the script readable and works for tools that read the view without naming it. A failed act stays as a comment, so the script is honest about what was tried.
- **2026-12-13. The agent changes the view.** The UI-context slice gave the agent sight of the screen and left driving it for later; this is that slice. `view` takes any part of the view in one call, applies it in a fixed order (split, focus, scene, line, glyph, master, selection, modes, cut, then the page's pane, tab, tool and zoom), never makes an undo step and returns the view afterwards. Ids are checked against the UI manifest when the page has one; outside the page pane, tab and tool are recorded and zoom has nothing to do, which the result says.
- **2026-12-13. Steps only the person takes are listed, and the agent offers the ones that need a click.** See "What only the person does". A file picker opens only on a person's click (`showDirectoryPicker()` and `showOpenFilePicker()` require transient user activation: [MDN, User activation](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/User_activation), read from its source in mdn/content on 13 December 2026), so the agent cannot open one; `view` with `offer` puts a button in the chat that runs the File menu item, and `report` and `diagnostics export` give the Problems tab's two buttons a CLI spelling. They are browser steps, so the script keeps them as comments. `render` gets no model tool: the agent reads geometry and sees images, and an SVG string would show it nothing new.
- **2026-12-13. The agent reads the word queue and storage, and starts a new family.** `words` and `project` with `storage` are read-only. `project` with `new` is refused over unsaved changes, as `open` is, so dropping work stays the person's step.
- **2026-12-13. Code mode waits for its own slice.** The `script` session tool only threw "not implemented", which made it look built to the tool lists and the CLI parity test. It is gone from the session tools; the catalog row says code mode is not built yet. Building it (a sandboxed worker that emits steps into a proposal) is a slice of its own, started from this doc's code-mode section in a fresh session.
- **2026-12-13. Every recorded run must replay.** `node evals/agent-run.mjs --replay-runs evals/runs` replays each recorded live run's script on a fresh start of its case and checks it leaves the same undo steps and unknown words, and that every line that failed live fails again. Of 902 transcripts recorded since 11 December, all replay except 8 from 11 December, which broke on purpose with later changes and are listed with their reason in `evals/replay-drift.json`. The check is case-independent on purpose: a case can change after its run was recorded. New view cases (`view-show-bold-proof-unkerned`, `view-open-zones-pane`, `view-proof-beside`) check the session's screen with a `screen` assertion; a live run at medium effort passed 12 of 12 with the zones-pane case (`evals/runs/2026-12-13-cli-parity-view-medium.json`), and the whole agent set passed 94 of 94 with this change (`evals/runs/2026-12-13-cli-parity-medium.json`; claude-opus-5-5, medium effort).
- **2026-12-13. One method behind every file act (rubric S4).** `tools.project` now takes a second argument, `{ by: 'agent' | 'person' }`, and the CLI's file commands, the File menu and the Accept button call it as the person. The model tool's schema does not change: it still has no delete, no free, no accept and no discard. Those are refused when `by` is the agent, so the line between the agent's steps and the person's sits in one place.
- **2026-12-14. A selector part that would match nothing silently is refused (docs/design/cli-ideas.md, cross-cutting).** An unknown glyph filter (`glyphs(colour=red)`, `glyphs(has(...))`), a filter value its scheme doesn't know (`case=tiny`), and an enum predicate value no element can have (`[type=wobbly]`, `[on=outer or counter]`) are teaching errors naming what is valid. Enum measures list their `values` in `src/measure/index.js` (a node's `type` and a segment's `type` from their vocabulary schemes, so `node[type=line]` is refused too), with `aliases` for words people use (`[faces=outer]` reads as outside, which seven recorded runs had typed and got nothing from; `cw` and `ccw`). A filter value is stored as its scheme's notation, so `case=Lower` and `case=lowercase` match what `case=lower` does, and `letters` combines with other filters. Filters are `case`, `category` and `subCategory`; `category` also matches a glyph's subcategory (`category=Uppercase`), checked against the subcategories the font's glyphs carry, since no scheme lists them. The `script=latin` this table used to list never worked and is gone.
- **2026-12-14. Each CLI command is declared in `src/agent/commandSpecs.js`.** Its effect (read, view, edit, file, browser, help), its flags (bool or value), whether other flags are its own parameters (`apply`, `tune`, `view`, `project`), what makes a line not replay (`once`), and whether it returns a set. `runCommand` refuses an undeclared flag before anything runs (`check --strict` used to read `--strict` as a glyph name), reading words as typed so a quoted `"--x"` or a JSON body is never a flag, teaches `--master=Bold` as `--master Bold`, and records the refused line as a failed act; the browser-only list and the not-replayed rules now come from the declarations. `find` takes its selector in quotes too. The pipe tokenizer, `--plan`, completion and `man` will read the same table.
- **2026-12-14. The agent drafts tickets; the person files them.** `ticket` checks a draft against its kind (`src/diag/ticketKinds.json`) and shows it as a card in the chat that opens the Report form filled in. Filing it on GitHub stays the person's click. See [problems and diagnostics](problems-and-diagnostics.md#tickets-the-agent-drafts).
- **2026-12-14. A shape target joins node, junction and ending targets (GitHub #295, slice 0).** `{ shape: '*' }` names the whole glyph and `{ shape: 'p2' }` one path, for treatments that draw from the whole outline, such as the line-fill Kim chose on 14 December 2026 (skeleton strands, plus a concentric mode). A shape is the layer's own closed paths; components are not part of it, so a glyph built only from components must be decomposed first. Its id is marked, `shape:*` or `shape:p2`, so an address such as `o/Light/shape:p2` never reads as the path itself. A treatment declares `targetKind: 'shape'` to take one; `attachTreatment` refuses a shape for a corner or ending treatment, a corner or ending for a shape treatment, `'*'` on a layer with no closed path, and a path the layer does not have or that is open. `treatmentTargets(layer, { shapes: true })` lists the eligible shapes: `'*'` at the centre of the outline's bounds (curve extrema, not handles) and each path at its top node, so an o's outer path, counter and whole glyph are three markers; a lone closed path is listed once, as `'*'`. Without the option the corner picking mode is unchanged, and a placed shape treatment is always listed (stale when its path is gone). Until the line-fill slice, `apply` refuses a shape treatment with a pointer to `edit` and `attachTreatment`. The model's tools and prompt are unchanged; the line-fill treatment itself comes in the next slice.
- **2026-12-14. A whole-layer transform carries anchors and component offsets; kerning scales with `transformKerning`.** The make-condensed command scales each layer to k of its width, and a value review of the commands found that its anchors, accent offsets and kerning stayed at the Regular's values. `transformPoints` with no ids now applies the matrix to each anchor, and its linear part only to each component's offset: the glyph a component uses is transformed in its own layer, translation included, so adding the translation again would move the composite twice, and its own scale is left alone for the same reason. A composite transformed without the glyphs it uses therefore gets new offsets and anchors but the same ink. A moved placement that follows an anchor live is left to the anchor; a scaled one, which the binder refuses, is moved here. With ids it still moves only those points. `transformKerning {factor, masters}` multiplies every kerning record in the masters named (default: the master being edited), rounded half away from zero so negative pairs do not drift looser, and leaves groups alone. It refuses a master whose kerning is not loaded because it is copied from its donor's UFO folder on save (addMaster's kerningCopied case), since that file would be saved unscaled. Checked by `test/ops.test.js`, `test/kerning.test.js` and the eval cases `transform-layer-moves-anchors` and `kerning-transform-condensed`.
- **2026-12-15. The binary, the MCP server and WebMCP are built as doors (Kim: "build all of them", 15 December 2026).** Each names its surface and caller and runs acts through the one session; the policy table of 14 December decides the rest. The Node-only parts (the folder adapter, the host, the stdio loop) live in `bin/`, since `src/` also runs in the page and its types check has no Node types; `src/doors/` holds only the transport-free MCP handler and the WebMCP registration. The folder is opened as a linked folder on a store in memory, reusing the app's sync, with one difference: a conflict writes nothing. Considered and not taken: a store whose root is the folder itself (it would write the folder on every store write, and lose the conflict check), and an MCP tool that runs a command line (a line runs as the person, so it would skip the person-only steps).
- **2026-12-15. A caller that only proposes cannot land changes another way.** A Fable review of the plan found that an MCP client or a web page could accept its own proposal with `commit`, undo or redo the designer's work with `history`, reject the designer's proposals, restore a checkpoint and open or start another project (which drops the session's undo and proposals). Now `commit` refuses an accept and `history` an undo or redo when the caller's row proposes even a small edit (`landsChanges`), a reject must name the caller's own proposal (a proposal records `by`), `project` judges a door's restore and export as the door's caller, not the agent's (so a web page's export is refused, not held), `open`, `new` and `copy` are the designer's for those callers, and `ask` takes only their own proposals as variants, under the labels their whys make, since the designer's pick accepts one as theirs. A second Fable review, of the built code, found the reject check could not see an export's or a skill proposal's caller, which now goes on both, and that the folder adapter let a write through a linked folder or a dangling link leave the folder, which it now refuses. The agent and the shell are unchanged: the agent still commits when the designer asks in the chat. Each is a case in `evals/geometric.json` (category `doors`) that checks the font afterwards.
- **2026-12-15. Held marks name their caller; the saved script is format 3.** `# by mcp` and `# by web` join `# by agent`, and runCommand replays the act under that caller's row. The format goes to 3 so an older reader refuses the file instead of applying a held act.
