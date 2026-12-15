# Design the app as a CLI

Status: study.
Purpose: Why an app should give every action a command line that the screen, the agent and the shell all call.

*Every interface becomes a client*

> Exported from the live design doc: https://claude.ai/artifact/AzG3Bwg5ucjqMPmPwBcsBU

14 December 2026 · Kim Granlund

Most software is built around the click, and clicks hide their verbs. Before you design another screen, give your app a command language that every action passes through, and make the screen one client of it.

## Your newest user can't see the screen

Software now has a user that has never touched a mouse. A language model working through tool calls can't hover, drag or guess what a greyed-out button means. It needs what the GUI quietly hides: a name for every action, the arguments it takes, what it will change, and whether it can be taken back.

Teams usually handle this by adding an API next to the app, or by having an agent drive the GUI through screenshots. Both create a second app. The API drifts from what the buttons really do, and the screenshot agent breaks when a pixel moves. The more durable move goes the other way. Design the command language first, and build the GUI as one more caller of it.

The running example is Stemma, a type design editor in the browser that I've been building with an agent alongside. Type design is a good stress test. Edits are precise geometry (move this node 12 units, put an ink trap on that corner), they span hundreds of glyphs and several weights at once, and a designer has to trust every change. Nothing here is specific to fonts, though. Read "glyph" as "document" and "node" as "record" and the argument holds for a spreadsheet, a CAD tool or a CRM.

## The thesis: every action is data with a text spelling

Two rules carry the whole design.

1. **Every change is a value, not a call.** An edit is `{ op, args }` plain data, applied through one operation registry. A canvas drag, a typed command, an agent step and a background worker's result are all the same shape. In Stemma, `registry.apply(layer, { op, args })` returns a new layer plus its undo and warnings, and never mutates its input.
2. **Every action has a CLI spelling.** The line `edit insertNode segment=s7 at.arc=0.5` and the agent's tool call `edit` with those arguments are the same thing, parsed by the same registry. One declaration per operation (a pure function, a JSON Schema for its arguments, and hints about its effects) builds the model's tool list, the command-line parser and the help text, so they can't drift apart.

Once those hold, the interfaces stop being separate apps. The GUI turns pointer gestures into commands. The chat turns a sentence into commands, through a model. A script is commands in a file. A protocol adapter such as an MCP server, or a web page that offers its tools to the browser's agent through the draft WebMCP API, turns a wire format into commands. Each is a thin front door to one kernel.

_Diagram: one kernel, five doors · three built, two sketched (see the live doc)._

Every door sends commands into the same session; only L0 operations change state, and every act lands in one script.

In Stemma today the agent sees 29 tools and the command line has 59 commands, and both end in `{ op, args }` steps on that one registry. Only the web app's own chat is built as a door so far. A shell binary, an MCP server and WebMCP are sketched as adapters of a few dozen lines each over code that already exists, which is itself the point: when the kernel is right, a new interface is a small job.

## Four properties you get for free

Make actions into data with a text spelling and four things come almost free. Each is expensive to retrofit into a click-first app.

**1. A transcript is a script.** Stemma keeps one session script for every act, whoever made it: the agent's tool calls, a typed command, a button in a pane, a canvas drag recorded as a `gesture` line. Before each act it writes the view lines that act reads (`glyph n`, `master Light`), so a pasted script replays on a fresh session. Bug reports become reproducible, chat runs become regression tests, and CI replays every recorded agent run against the current code.

**2. Undo carries a reason.** An edit from the agent lands as one undo step labelled with its why, in the person's words: "Ink traps at 0.5 stem deep on 1 inside corner". A job across 200 glyphs is still one step. The history panel stops being a list of anonymous changes and starts reading like a log of decisions.

**3. Things are addressed by identity, not position.** `n/Bold/p2/n14` is node 14 on path 2 of the Bold layer of the n, and that id survives other edits. Point indexes and screen coordinates shift whenever anyone else touches the document; ids don't. That is what lets an agent's proposal stay valid while the designer keeps drawing, and a script written yesterday still apply today. Names print, ids hold: rename a glyph and every saved selection prints the new name.

**4. One gate decides who may do what.** Because every change passes one kernel, policy lives there and not in each interface. Stemma's agent edits directly with undo, but its edit becomes a proposal (a dashed ghost on the canvas, accept all or part) when it passes the review threshold or uses an operation on an always-propose list such as overlap removal or export. A few steps belong to the person alone: deleting a project, freeing storage, accepting an export. No door has to reimplement these rules, and no door can skip them.

## The patterns underneath, and where each one bends

None of this is new. It is a set of classic patterns that finally pay off together, because the new user reads and writes text. Unix pipes (Doug McIlroy proposed them in 1964; they shipped in Version 3 Unix in 1973) showed that small named verbs compose. The Gang of Four catalogue (Gamma, Helm, Johnson and Vlissides, 1994) named most of the object-level pieces. Alistair Cockburn's ports and adapters (2005) states the architectural goal almost word for word: "allow an application to equally be driven by users, programs, automated test or batch scripts." Swap "batch scripts" for "agents" and that sentence is this article.

An analogy earns its place only if it predicts something, and each one below also breaks somewhere. The breaks are where the design decisions live.

| Pattern (origin) | Mechanism in Stemma | Where the analogy breaks |
| --- | --- | --- |
| Command (GoF, 1994) | An edit is `{ op, args }`; each op that adds something names its inverse, so undo is another command | GoF commands are objects with an `execute()` method. Here they are inert data that a registry interprets, which is what makes them serialisable, loggable and safe to accept from a model |
| Memento (GoF, 1994) | `apply` returns the new layer with its undo record; a font-wide job is one undo step | Mementos are opaque snapshots. These records are readable steps with a label, so history doubles as an explanation |
| Event Sourcing (Fowler, 2005) | The session script logs every act; a fresh session replays it to the same state | Event sourcing logs facts that happened. The script logs commands, which re-run logic, so a changed operation can replay differently. That is why CI replays recorded runs and fails a pass it can't reproduce |
| Interpreter (GoF, 1994) | One grammar parses CLI lines and the selector language; higher tiers compile down to L0 operations | The top tier, intent, is interpreted by a language model, which is not deterministic. So it must emit L0 data a person or a test can inspect, never act on its own |
| Facade (GoF, 1994) | `session.tools` and `dispatch(name, input)` give every caller one surface over the model, history and proposals | A facade usually hides a messy subsystem. Here the face is the contract, and the subsystem is shaped to fit it |
| Ports and Adapters (Cockburn, 2005) | GUI, chat, a shell binary, an MCP server and WebMCP are adapters over one session | Ports assume adapters are interchangeable. Doors here differ on purpose: opening a file needs a person's click, and some steps are refused to any agent |
| Pipes and Filters (McIlroy, 1964; Unix, 1973) | `glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]` filters step by step; `pipe` runs steps as one undo record | Unix streams text between stages. Stemma passes named handles (`$traps`), so 300 ids never cross the model's context window |
| Strategy (GoF, 1994) | Path booleans and curve fitting sit behind one interface, pure JS first, WebAssembly to be benchmarked; treatments are parametric strategies on a corner | Holds well. The only strain is that a treatment can stay live and re-apply on every edit, which makes it closer to a constraint than a one-off algorithm choice |
| Observer (GoF, 1994), as signals | The session copies a few coarse roots (font, glyph, selection, scene) into Solid signals; each panel redraws from the roots it reads | Classic observers watch the model itself. Here signals are a projection; the session stays synchronous and is the source of truth, so a tool always reads its own writes |
| CQRS (Greg Young, via Fowler, 2011) | Read tools (`find`, `measure`, `inspect`; most tools are read-only, as each tool's `effect` says) never change the font; L1 measures are computed, never stored | There is one model, not separate read and write models. It is command-query separation at the tool boundary, which is the part worth keeping; Fowler himself warns against full CQRS across a whole system |
| Proxy (GoF, 1994), as an approval gate | An agent edit over the review threshold, or on the always-propose list (settled decision SD3, `docs/INDEX.md`), comes back as a proposal instead of landing | A proxy is meant to be transparent. This gate changes the result's type (applied versus proposed), so every caller has to understand it. It is closer to a policy decision point than a proxy |

The pattern that matters most is the plainest one: Command, taken literally as data. Most of the others fall out of it.

## The hard parts, honestly

The approach costs something in four places. None is a reason not to do it, but each needs a decision early.

**Direct manipulation still has a frame budget.** If a drag builds a command, runs it through the registry and redraws on every pointer move, that path has to fit in a frame. Stemma budgets 4 ms on the main thread and checks it in CI with a real mouse drag of 20 nodes on a 500-node glyph; on the test machine a frame takes about 3 ms. The trick is that a drag previews many steps and commits one undo step on release. Commands as data are cheap; allocating, logging and diffing them at 60 Hz is not, unless you plan for it.

**Granularity drifts both ways.** Commands that are too fine (move one point) flood the model's context and the history. Commands that are too coarse (make it bolder) hide the geometry and can't be checked. Stemma answers with layers: L0 operations are the only code that changes geometry; measures, treatments, font-wide jobs and intent all compile down to L0. The model sees a few dozen tools, and the L0 operations (`npm run validate` counts them) are arguments to one `edit` tool rather than tools of their own.

_Diagram: five tiers · one writes (see the live doc)._

The model can work at any level, but whatever it asks for arrives at the bottom as L0 steps a person or a test can read.

**Names drift, and names are now an API.** Once a model and a hundred saved scripts depend on `nudge`, renaming it is a breaking change. Stemma keeps one verb list, renames ops through a deprecation window (the old name still works for one release, with a `renamed` warning in the result), and keeps the vocabulary as runtime data. A word it doesn't know is queued for a person, never guessed.

**You must test outcomes, not call text.** There are many correct ways to put an ink trap on a corner. An eval that compares the agent's tool calls to a golden transcript fails good runs and passes lucky ones. Stemma's geometric eval cases (`npm run eval` counts them) each assert on the font afterwards (a node count, an angle, a width), and a negative control confirms that wrong calls fail them. Because the transcript is a script, every recorded run can be replayed and graded again whenever the code changes.

_Diagram: the replay loop · 4 steps (see the live doc)._

The log you already keep for undo and bug reports is also your regression suite.

## A checklist for your own app

Ten questions to ask of any app you want people and agents to share. Each "no" marks a place where one interface knows something the others don't.

- [ ] Can every action a user takes in the GUI be written as one line of text?
- [ ] Is every change a plain data value, applied through one registry, whichever interface sent it?
- [ ] Does one declaration per action generate the tool list, the CLI parser and the help, so they can't drift?
- [ ] Does the log of a session replay to the same state on a fresh one?
- [ ] Does each undo step say why, in the user's words?
- [ ] Are things addressed by stable id, never by index, position or display name?
- [ ] Are reads and writes separate tools, with reads marked as safe?
- [ ] Do approval rules (when to propose, what only a person may do) live in the kernel rather than in each interface?
- [ ] Do higher-level actions compile down to a small set of primitives that alone change state?
- [ ] Do your agent evals check the state afterwards, not the calls made?

## Design the language first

Your UI is one client among several, and soon it won't be the busiest one. The screen is still where a person sees, judges and corrects the work, so it matters more than ever. It just stops being where the app's meaning lives. That meaning belongs in a small, named, replayable language of actions that a designer, a script and a model can all speak.

Build that language first. Then each new interface, whether a chat, a protocol adapter or something not invented yet, is an afternoon's adapter rather than a second app.

## Decisions

- **2026-12-14. This article states why Stemma is built CLI-first.** It lands beside the design docs as the reason behind the one-kernel and one-script rules; the specifics live in `agent-tool-api.md` and `cli-ideas.md`, and this file repeats none of them as rules.

## Sources

Checked 14 December 2026.

- Erich Gamma, Richard Helm, Ralph Johnson and John Vlissides, *Design Patterns: Elements of Reusable Object-Oriented Software*, Addison-Wesley, 21 October 1994 ([overview](https://en.wikipedia.org/wiki/Design_Patterns)). Command, Memento, Interpreter, Facade, Strategy, Observer, Proxy.
- Martin Fowler, [Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html), 12 December 2005: "Capture all changes to an application state as a sequence of events", including complete rebuild by replay.
- Martin Fowler, [CQRS](https://martinfowler.com/bliki/CQRS.html), 14 July 2011: credits Greg Young, builds on command-query separation, and advises caution outside specific bounded contexts.
- Alistair Cockburn, [Hexagonal Architecture](https://alistair.cockburn.us/hexagonal-architecture/), 4 September 2005: the intent statement quoted above.
- [Pipeline (Unix)](<https://en.wikipedia.org/wiki/Pipeline_(Unix)>): McIlroy's 1964 memo and pipes in Version 3 Unix, 1973. The memo itself could not be opened when checked.
- [WebMCP, Draft Community Group Report](https://webmachinelearning.github.io/webmcp/), 10 December 2026: a draft, not a W3C Standard; which browsers ship it is unverified.
- Stemma: `kimgranlund/stemma-project` main at `6a25da6` (README, `docs/design/agent-tool-api.md`), and the explainer [Stemma as a CLI](https://claude.ai/artifact/SNcQL4JDbx2KDVSQVFHxqQ).
