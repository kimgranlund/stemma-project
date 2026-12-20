# Who made each undo step

Status: spec.
Purpose: An undo step says who made it, an agent's answer is undone in one go, and the agent is stopped once before it overwrites an edit it has not been told about.

> Exported from the live design doc: https://claude.ai/artifact/UU1UqLW3Ux32YvBBNYgawR

2026-12-20 · Issue #702

## What happens on main today

Reproduced at c2007f5:

- An undo step holds a label and its glyphs, and nothing about who made it. Two edits for one request are two steps with nothing tying them together.
- The agent read the n, the designer set its width to 700, and the agent's 610 then applied with no warning. The same happens after the designer undoes an agent's edit.
- The agent's `undo` took back the designer's own last step, and its result did not say whose it was.

Proposals are checked against changes made since (`commit` in `src/agent/commitTools.js`); direct edits are not.

## The step's shape

An undo step gains fields and loses none. It stays one object per edit, never merged or copied: the save state, the Node host and the decision cards hold steps by identity.

| Field | Holds |
|---|---|
| `by` | The caller kind that made the edit (`src/core/policy.js`): for a proposal, the one that proposed it |
| `acceptedBy` | The caller that accepted it, only on a proposal that waited |
| `turn` | The id of the chat request the agent was answering, only on a step it landed itself |

- `commit` already takes the caller its tool took before any wait, so `by` is right when a drag lands while `apply` waits on a worker. A canvas gesture takes the running caller, which is the person's outside a replay.
- `turn` is a counter on the session that the chat sets when a request starts. The chat stays busy until a running tool settles, so no tool of one request lands in the next one.
- A saved proposal reopens as the person's, as before, unless a door made it.
- A replay runs most lines as the person, so it does not rebuild `by` or `turn`. The font digest does not read them, and the replay of recorded runs compares labels only.

Shown: the Changes tab marks a step that is not the person's or the shell's ("Agent", "MCP client"). The lines in `history/index.jsonl` and `history/sessions/` gain `by`, and `acceptedBy` when there is one. An agent's `undo` or `redo` answers with `by` when the step was not its own. The `history` list keeps its two lists of labels.

## Undo a turn

`history('undo', { turn })` takes back the steps of one turn, newest first; `redo` is its mirror. The command is `undo --turn`, for the turn the newest step belongs to.

- It runs only when the turn's steps on the stack are the newest ones, with nothing between them. Otherwise it changes nothing and names the step in the way, as a decision card does.
- It is written to the session script as that many plain `undo` lines: a replay cannot know the turn.
- A proposal the person accepted is not in the turn: accepting was their decision, and its card has an Undo. One the agent accepted when asked is.
- After an answer that left steps, the chat shows "3 edits · Undo all", then "Redo all" once undone. An answer that was stopped shows it too, since its edits stay.
- Not covered: if the agent itself undid something during the turn, "Undo all" does not bring that back.

The `history` tool's schema does not change: the model already undoes step by step.

## Edits the agent has not seen

**The list.** The session keeps the changes the chat's agent has not been told about: each step another caller lands, undoes or redoes, as keys of what it changed (glyph id, master, and the width, point, path, component, anchor, treatment or field). A renumbering of point ids counts as the whole layer. Steps are kept by reference when they land and compared only when the list is read, so a drag costs nothing more.

**Tell.** The next request carries the list ahead of the words, and the next tool result during a turn carries it too: at most ten lines, such as "n Light: width 605 to 700 (Wider)", then a count of the rest. Told changes leave the list when the chat keeps the turn. A turn that is stopped or fails is not kept, so what it was told goes back on the list, and the steps the agent made in it join the list. A new chat or another font empties it.

**Stop once.** A direct edit by the chat's agent that changes a key on the list is refused before it takes a `$p` number. The error names the change and the value now, which tells the agent, so the same edit sent again applies. An edit that touches other values applies.

- The verdict is the caller policy's: `decide` gains `unseen: true` on an act and a column for it, which refuses the agent and leaves every other row as it is. Doors only propose, and a proposal has its own check.
- The rule runs only for a call the chat makes, never for a typed or replayed line. The script keeps a stopped edit as `# not run (agent, unseen change): edit …`, which `replayScript` does not read as an act. The committed copy drops its text, as it does a failed line's.

**The limit.** Once told, the agent can still choose badly. Only a live run shows how it acts on the list.

## Build order

Each is its own pull request.

1. `by`, `acceptedBy` and `turn` on the step; the Changes tab, the saved history and the agent's undo result.
2. Undo and redo of a turn: the session, the command and the chat line.
3. The list, and telling the agent.
4. The policy column, then the stop.

Checks in each: the model view (`evals/modelView.mjs`) is unchanged; all recorded runs replay; every rule has a control that fails without it. In 4, the stop never fires in a recorded run or a reference solution. Scripted chat tests cover an edit made mid-turn, a stopped turn, a retry that applies, and a drag while a tool waits. A paid run waits for Kim's word.

## Decisions

- **2026-12-20. Kim chose the recommended option on all four questions (#702).** Cmd-Z keeps taking back one step, and "Undo all" in the chat takes back the answer. "Undo all" changes nothing when the designer has edited since, and names the edit. An agent about to overwrite an edit it has not been told about is stopped once and told. The agent may undo a step the designer made, and its result says whose it was.
