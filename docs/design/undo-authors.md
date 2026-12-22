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
- `turn` is a number the chat takes for each request, and each tool call it makes carries it, as the call carries its caller (`whoNow` in `src/agent/session.js`). A tool that waits takes both before it waits. Below, "a call the chat makes" is a call with a number: evals without a chat, typed lines and replays, one during an answer among them, never are.
- A proposal reopened from the project's files keeps its author for `by`, taken from the saved record, whichever caller it reopens as, and a save writes that author back. An author that is no caller kind reads as the person.
- A replay runs most lines as the person, so it does not rebuild `by` or `turn`. The font digest does not read them, and the replay of recorded runs compares labels only.

Shown: the Changes tab marks a step that is not the person's or the shell's ("Agent", "MCP client"). An agent's `undo` or `redo` answers with `by` ("the designer") when the step was not its own, and with `acceptedBy` when the designer accepted it. A proposal the designer made stays unmarked when the agent accepts it. The `history` list keeps its two lists of labels. The chat's note when it stops at a limit counts the turn's own steps, where today it counts the designer's too.

The history files do not say who made a change yet: git keeps them, so in an open font repository that is published. It is an open question for Kim.

## Undo a turn

`history('undo', { turn })` takes back the steps of one turn, newest first; `redo` is its mirror. The command is `undo --turn`, for the turn the newest step belongs to.

- It runs only when the turn's steps on the stack are the newest ones, with nothing between them. Otherwise it changes nothing and names the step in the way, as a decision card does.
- It is written to the session script as that many plain `undo` lines: a replay cannot know the turn. Only the first takes the view lines from before the act. `undo --turn` throws when the newest step has no turn or another step is in the way, so its `# failed` line fails again on replay.
- A proposal the person accepted is not in the turn: accepting was their decision, and its card has an Undo. One the agent accepted when asked is.
- After an answer that left steps, the chat shows "3 edits" with Undo all, then "3 edits undone" with Redo all once undone, until a new edit clears the redo steps. An answer that was stopped or failed shows it too, since its edits stay. The line is one of the log's quiet lines, as "with 3 points" under a message is, with a link button (`docs/design/ui-components.md`).
- A step of the turn that the agent took back itself stays undone through "Undo all" and "Redo all", which returns to the font the answer left.
- Not covered: if the agent undid a step from before the turn, "Undo all" does not bring that back, and the line says so. An older step the agent redid in the turn stays, or is the step in the way.

The `history` tool's schema does not change: the model already undoes step by step.

## Edits the agent has not seen

**The list.** From the chat's first request, the session keeps the changes its agent has not been told about: each step that no call the chat makes lands, undoes or redoes (the chat marks its calls, so a script replayed during an answer is not one), as keys of what it changed. Steps are kept by reference when they land and compared only when the list is read, so a drag costs nothing more.

| Part of a step | Keys |
|---|---|
| Glyphs, per master | width; each point, path, component, anchor and treatment by id |
| Masters | each kerning pair and group; each metric; a master that came or went, which covers its layer in every glyph |
| Project fields | each field |
| A step that changed more than 20 glyphs | the step, as one change that covers those glyphs |
| Anything else that changed | the whole layer, glyph or master, so no change is without a key |

Glyphs are keyed by id, so a rename is followed, and a glyph deleted and made again by name is a change to the whole glyph. A renumbering of point ids counts as the whole layer. A whole layer, glyph or master covers every key inside it. A change undone back to where it was leaves the list. The agent's own change on top of an untold one leaves it there, with the value as it is now.

**Tell.** The next request carries the list ahead of the words, and so does the next tool result during a turn: at most ten lines, such as "n Light: width 605 to 700 (Wider)", then a count of the rest. Names, labels and values someone typed are folded to one line and cut at 60 characters, so none can start a line of its own. A line is never cut, since everything it stands for counts as told: past four of a kind it names four and counts the rest, as in "9 kerning groups changed: …".

- A change is *told* once its line is in a message. The note goes after the results of every call of one model answer, since those all ran before the model reads any of them; no edit can run between the note and the model call that carries it.
- Lines past the ten stay untold and go with the next result.
- Told changes leave the list for good when the chat keeps the turn. When a turn is dropped (stopped, refused or failed), what it was told goes back on the list, and the steps the agent made in it join the list. Nothing goes back when another font was opened in it. The lines on the last results of a turn that ends at a limit never went out, so they go with the next request.
- A new chat or another font empties it.

**Stop once.** An edit that a call the chat makes would apply directly is refused when it changes an untold key. The error names every such key with its value now (a layer with many is named once), and once the results have gone out those keys are told, so the same edit sent again applies. An edit that touches other values applies.

- The verdict is the caller policy's: `decide` gains `unseen: true` on an act, and the table a column for it. The agent, `mcp`, `web` and `ci` refuse in it; the person and the shell act directly. Every guest row is then as strict as the agent's, so `noLooser` gives the same answers as today. Only the chat's agent ever reaches it: doors propose, and the person accepts.
- It is asked where a change lands (`commit`), so it covers an edit and the agent accepting a proposal, its own or another's, once everything else has let the change through. A large edit still becomes a proposal. A stopped edit gives its `$p` number back, since nothing holds it yet; a stopped accept leaves the proposal open.
- A path's list of points is one value, so two hands adding points to one path do meet: where a point lands depends on the points around it.
- The error names ten glyphs or masters in full and up to a hundred more by name, then counts; all of them count as told. What a glyph or master named as a whole covers is told with it.
- A stopped `restore` has already written its "Before restore" checkpoint; sent again on the same font, it uses that one.
- A write that would put glyphs in another place over an untold reorder is stopped too. On either side the order counts as changed where glyphs that stay change places, whatever else the step does; a glyph added, deleted or renamed moves none. An older proposal carries no order of its own unless it adds, renames, deletes or orders glyphs, and then it is worked out again on the font as it is.
- A stop has its own flag on the tool result, as a skill's refusal has, so it does not count as a malformed call.
- No tool of the model's plans an edit, so `edit --plan`, which only a typed line takes, has nothing to say of it.
- The script keeps a stopped edit as `# not run (agent, unseen change): edit …`, which nothing reads as an act. The committed copy keeps only `# not run (agent) edit`.
- A stopped edit leaves no handle, queued word, view change or undo step.

**The limit.** Once told, the agent can still choose badly. Only a live run shows how it acts on the list.

## Build order

Each is its own pull request.

1. `by`, `acceptedBy` and `turn` on the step; the Changes tab, the agent's undo result and the limit note.
2. The chat's calls carry the number, so a script line replayed during an answer takes none; undo and redo of a turn: the session, the command and the chat line.
3. The list, and telling the agent.
4. The policy column, alone, with its dated entry beside the table in `docs/design/foundation-gaps.md`. No geometric case can reach this column, so the entry says that the unit test and the chat tests cover it.
5. The stop.

Checks in each: the model view (`evals/modelView.mjs`) is unchanged, all recorded runs replay, and every rule has a control that fails without it. The scripted chat tests cover:

- a drag while a tool waits, and an edit made in the middle of a turn;
- two edits in one model answer, with the designer's edit landing before the first;
- a stopped and a failed turn, and a retry that applies;
- one row for each part of a step in the table above;
- a change undone back, and a glyph deleted and made again.

In 5, the stop never fires in a recorded run or a reference solution. No geometric case can reach slices 3 and 5, which need a chat: the scripted chat tests assert the font's state in their place (X10). How the model acts on the list is unproven until a live run, which waits for Kim's word.

Found and left alone: Stop does not stop calls of the same model answer that have not started; their edits land, and the list covers them.

## Decisions

- **2026-12-22. An accept that leaves out every glyph a proposal shows is refused (Kim, #731).** Kim decided it twice that day: first where the proposal also changes kerning, then for every proposal that shows a glyph. With `setWidth n` and a pair waiting, `accept --except n` landed the pair alone, as one undo step under the label of the whole edit; with no pair, or with a sort or an alternates rule, it closed the proposal with nothing landed, and so did a mistyped name. It now changes nothing, the proposal stays open, and the refusal says to pick at least one of the glyphs it shows, accept the whole proposal or reject it, and names the kerning (groups included) only where there is some. The rule is in `commit` (`src/agent/commitTools.js`), so a typed line, a script and the agent's tool all meet it; the cards accept whole. It is judged on the proposal as shown, before the edit is run again, so what the designer changed meanwhile cannot close it; where its glyphs are all gone it says to reject it.
  - **A proposal that shows no glyph lands whole, with or without a pick,** since it has none to leave out: kerning did, and a sort now does too, which a pick used to drop. One that must land whole (a family name, a master, an axis) keeps its own refusal.
- **2026-12-22. An accept lands on the glyphs the proposal showed, by id (#731).** With `setWidth v` waiting, `v` deleted and `o` renamed to `v`, the accept used to widen `o`'s glyph. A step that names a glyph that is gone, where another has the name now, is stale: a width, a rename, a kerning pair or group, a component's base, a spacing link, a rule or a swap (`followSteps` in `src/agent/commitTools.js`). An edit that runs glyph by glyph loses only that glyph, as where a glyph is simply gone; one that runs again whole changes nothing. A waiting sort passes over the gone glyph. Kerning groups, links, alternates rules and derived swaps now follow a rename too: they went stale or took the other glyph after a swap.
  - **A name picked in a part accept is the glyph the proposal shows under it,** since the card shows the proposal's names, whoever has the name now. Only a name the proposal does not show is read as the name one of its glyphs has now. So after a swap of `n` and `o`, picking `n` lands on the glyph now called `o` alone, and a pick no longer brings the delete of the glyph that has the name since. Half of a rename is still refused, by the glyph.
  - **A part that leaves the gone glyph out lands:** that glyph's own steps are left out with it.
  - **A part is refused where a component's base is left out and its name is another glyph's in the font,** as where the base is missing. It used to place the other glyph, with or without a rename meanwhile.
  - **A waiting batch rename lands whatever the order of its glyphs,** two that took each other's new names included.
  - **A record left out of a part, whose name is another glyph's since, is not made.** With a restore of `zz` and a width of `v` waiting, and `v` given an anchor and renamed to `zz`, a part without `zz` put the record over the designer's glyph and lost the anchor. The record and every later step on it are now left out, so the other steps land (`followSteps`). Where a step that lands still names it, the part is refused, since a picked glyph's component, link or rule would use the designer's glyph; and so it is where that glyph would take the record's kerning, which lands whole. A step before the record can name it, and a restore of a checkpoint puts kerning back by name (`restoreProject`), so what is compared is the kerning that would land under that name with the kerning there now. The kerning of a glyph renamed since is judged by what would land too, whatever steps are left out: with `o` put in a group, drawn over by a record and deleted, and `o` renamed to `q`, the group would stay on `q`, which the proposal never showed. So a change to a renamed glyph's kerning, or to that of one drawn over a glyph that has its name now, has to be one the proposal showed: none for a glyph it showed gone, and no group it did not show. Otherwise a part is refused, which says to reject the proposal and make the edit again, and the whole is stale. For a record left out whose name is the designer's glyph's now, the refusal says to give that glyph another name and pick the record too: picked while its name is taken, it goes stale and uses up the proposal. Where no glyph has the record's name, as for the B of a range whose A is the designer's now, it says to pick the record too. A glyph a restore draws again that is left out and has another name now is refused the same way where a new glyph has its old name, and there it says to reject the proposal and make the edit again. *Why not a spare name:* the record first stood under a name nothing had, and that name got out, into the kerning and into a refusal (Fable's review).
  - **A record an edit makes and then renames lands under the later name,** where that one is picked and the first is another glyph's now. If it was to take kerning along, the part is refused, as in a font nobody changed.
  - **A refusal names the glyphs to pick by the proposal's names, which is how a pick is read,** with the name each has now where the two differ: "Include c (now o)". Where no pick would help, it says to accept the whole proposal, to reject it or to revise the selection. A component whose base is gone says so.
  - **A component the glyph has already is not refused as a new one** when the part leaves its base's replacement out.
  - **The profile of a corner or head component follows a rename too.** A test makes every operation argument that may hold any text say whether it names glyphs (`test/ids.test.js`).
  - *Left:* a record that carries the id of another glyph still in the font can land on that glyph once it takes the record's name, as before; a renamed glyph the proposal showed with a change to its pairs is not checked for which pairs land; where two glyphs swapped names and the edit put both in a group between drawing over one and over the other, one of the two can land without the group; a component inside a record lands by its base's name, as before, so after a swap it can place the other glyph; the kerning lands whole beside a part (with no glyph picked it is refused, the entry above), so a pair that names a gone glyph makes the part stale; a composite left out of a part can still bind to a new glyph that takes its base's name; the glyph names inside `setSystem`'s letters and a `restoreProject` are not followed, so kerning a restore brings back goes by the names it was saved with: where that would change the kerning of a glyph renamed since, and the proposal showed no kerning change for it, the whole restore is stale and a part is refused, and a restore made again lands; where it showed one, or the glyph has no kerning of its own now, the kerning lands under the old name; two single renames can go stale by their order, where the designer gave one glyph the name the other was to take; a part is refused, where it landed before, when an edit draws one glyph under two new names, the glyph's own name is drawn over or deleted, and the record left out has a name the designer has used since (it reads as half a rename, and to pick both names, as the refusal says, goes stale); a part is also refused, where it landed before, when the kerning that changes under the name of one left out is that of the glyph that has the name now, a picked one or one the proposal does not show; a record with another id that took a glyph's name no longer removes that glyph where the designer has renamed it to the name of a second record, which is left out, so both stay; and a `deleteKerningPair` for a name that had no glyph when it was proposed takes the pair of a glyph that has the name since.
- **2026-12-22. A held restore goes stale where another glyph has its name now (#731).** An accept that runs a waiting `restoreGlyphs` again used to put each record under its name whatever was there. With a restore of `zz` waiting and `v` renamed to `zz` since, `v` was gone with no word; a waiting delete (`null`) took the glyph the same way. An edit that runs again is now stale where it would take a glyph from the font, move it, or draw another over it, and the proposal never showed that glyph changing so; and where two glyphs it showed apart would land under one name. A part accept that leaves that glyph's name out still lands, unless two of the edit's own glyphs come to one name. *Left:* a proposal saved and opened again after the rename is built anew on the font as it is, so it shows and lands the replacement; a glyph deleted and made again meanwhile is another glyph, so a waiting delete of the first is stale; and a checkpoint's record of a glyph the designer has renamed since can land as a copy beside it.
- **2026-12-22. The line under an answer names a step the agent redid (#751, item 4).** It reads "The agent also redid "Wider", which stays applied." beside the answer's edits, and "The agent redid "Wider"" when that is all the answer did, as it does for a step the agent undid. With both: "The agent also undid "A", which stays undone, and redid "B" and "C", which stay applied." "Undo all" leaves such steps. A name goes while the step is not as the agent left it, and comes back when the person puts it back; once a later answer has left the step the other way, the earlier line no longer names it (`turnMoved`, `ui-components.md`). `answerSteps` also gives the chat's note at a limit its list of the answer's own steps (item 10).
- **2026-12-21. An accept follows names step by step, and an edit that changes nothing says so (#731, after #733's review).**
  - **A name is followed until a step gives it to another glyph.** A proposal can rename or delete a glyph and give its name to another. If the designer renamed that first glyph meanwhile, the accept used to follow every use of the name to it: the new holder never landed, or landed under the wrong name. A proposal now keeps which names each of its font steps created and gave (`naming`), and an accept follows the steps one by one (`followSteps` in `src/agent/commitTools.js`), whichever operation gives the name.
  - **A held batch rename lands the names it showed.** Its find and replace is not run again on a name the designer gave since, which would land a name nobody saw, or none; a glyph it showed no new name for keeps its own.
  - **A restore of a renamed glyph lands under its new name.** It used to be dropped, with the proposal used up. A restore that puts another glyph under the name takes the name as it is, and the renamed glyph stays.
  - **A whole accept that runs again lands all it does to the glyphs the font has now, under the names it gives them,** so a composite made meanwhile follows a rename, and no glyph is lost for a name the proposal gave and took back. Only a glyph it would make now and did not show is left out. A part accept lands the glyphs that were picked; a name that passes from one glyph to another stands for both.
  - **The glyph in view is followed by its id,** through a batch rename and a chain of renames too. Where two glyphs share an id, the one that kept its name is the one meant: a rename used to rename its twin.
  - **No step, no undo label.** An edit that leaves the font as it was returns `undoLabel: null` and a `noChange` warning, since an undo after it takes back the step before. A `setWidth` to the width a glyph has still lands a step.
  - **The lists of names in refusals are capped at 2,000 characters** as well as in number (`nameList` in `src/agent/unseen.js`), and an edit that copies the masters unchanged no longer reports `masters` as changed.
  - *Left:* a part accept picks by name, so after the designer swaps two glyphs' names a pick can mean the other one; a restored glyph's components keep the base names it was saved with; and a composite made meanwhile cannot be picked in a part accept.
- **2026-12-21. An accept follows a rename into a held sort, leaves no empty step, and caps its refusals (#731).** A sort's `order` (`restoreGlyphs`) names glyphs, so an accept now follows a glyph renamed while the sort waits, and it keeps its sorted place instead of going last. Masters a proposal copies with nothing in them changed are no change: the accept lands no empty undo step. The two refusals of a part accept, a rename split and a left-out kerned glyph, name at most 110 glyphs and count the rest, as a stop does. Left: two glyphs with one id act on each other, and the home for making ids unique is the `restoreGlyphs` op and opening a font, not the accept; and the kerning rule still refuses a left-out glyph whose only pairs are with glyphs the same accept deletes, which Kim kept.
- **2026-12-20. Seen live: the agent acts on what it is told (#702).** Four chats of two requests each with Claude Opus 5.5 at medium effort, one run, $0.45, approved by Kim. The designer widened a glyph from 620 to 700 between requests, and "10 units wider" gave 710. The agent did not repeat a step the designer had undone, and said it left it. It followed a glyph renamed from `o` to `o.alt`, after one read of the old name failed. Stopped by an edit made while it was answering, it asked whether to keep the designer's 700 or set the 640 asked for. One run of four easy cases shows the notes are read, not how often a choice is wrong.
- **2026-12-20. Four gaps in the stop are closed (#714).** A restore over the designer's reorder is stopped for the order, which no undo step had carried when the stop was asked. A stopped restore sent again writes no second safety checkpoint, unless an edit landed while the first was saved. The stop names at most 110 glyphs and counts the rest. The speed test compares two sizes instead of a time limit, so a slow machine does not fail it and an even slowdown does not either. *Left as they are:* a glyph made again by name, a redo over the designer's undo (each is rare, and the first is told in the next note), and one key for the whole `designspace`.
- **2026-12-20. An accept changes the glyph order only where the edit does (#714).** A proposal used to keep the whole font's glyph order from when it was made, so accepting an older one undid a reorder made since, for the designer as well as the agent. Now only a proposal with an op on the whole font carries an order (it is run again on the font as it is, if that changed), and any other leaves the order alone, so there is nothing to stop. A restore that changes only the order lands as an undo step; it used to say it applied and do nothing. The order is matched by glyph, not by name, so a rename, a swap of names or a delete left out of a partial accept leaves its glyphs in their places; they used to go last or trade places. *Kim, 20 December 2026:* half a rename is refused. Accepting one of its two names, or one side of a swap, left the glyph under both names or neither. *Kim, the same day:* the saved history does not say who made a change; undo shows it while the project is open. *Kept by Kim on 21 December 2026 (it had not been asked of Kim before):* where a proposal also changes kerning, a glyph that the kerning or a group names cannot have its rename, its delete or its making left out, since the kerning lands whole and would not fit the glyphs kept.
- **2026-12-20. Kim chose the recommended option on all four questions (#702).** Cmd-Z keeps taking back one step, and "Undo all" in the chat takes back the answer. "Undo all" changes nothing when the designer has edited since, and names the edit. An agent about to overwrite an edit it has not been told about is stopped once and told. The agent may undo a step the designer made, and its result says whose it was.
- **2026-12-20. The first slice's calls (#702).** The Changes tab leaves the shell's steps unmarked, since the shell is the designer at a keyboard. The history files do not say who made a change until Kim decides, since git keeps what they say.
- **2026-12-20. A call carries its answer's number (#702, the second slice).** The plan had the session hold one open turn while the chat answered. A number on the call needs no closing, and a replayed line cannot take it. (21 December 2026: the view does need the end. `turnRunning` is set as an answer begins and cleared as it ends, for the presence marks only; see `ui-components.md`, "Presence marks". The calls still carry the number, and a step the person accepts carries `proposedIn`, not `turn`.)
- **2026-12-20. What the list keeps and says (#702, the third slice).** A change counts as told once its line is in a message, not once a model call has gone out, since no edit can run between the two. A step that changes more than 20 glyphs is one line that names up to 100 of them, and a new or deleted master covers its layers: with a line for each glyph, adding a master to 65,003 glyphs took 8.6 seconds a round and never ran out. The agent's own edit on an untold value does not count as hearing of it.
- **2026-12-20. How the stop is asked (#702, the fifth slice).** It departs from the plan in three ways. It is asked in `commit` after everything else, and the `$p` number is given back, where the plan asked before the number: asking first would have judged twice what applies directly, and would have let the agent accept its own proposal over an untold change. `edit --plan` says nothing of it, since only a typed line plans an edit. And the plan took each proposal's own check to be enough, which holds only where a person accepts.
