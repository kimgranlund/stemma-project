# Triage: what opening a font found, kept and mended

Status: spec.
Purpose: List what opening a font found, also after a save, keep the text a save would replace, and give a model the steps that mend it.

Asked for by Kim on 22 December 2026 (#872): a general set of command line triage functions, and a function that lets a model fix a problem without destroying the source file.

## In short

- **Keep.** Before a save writes over a file and loses something that was in it, it keeps the original in the project's `originals/` folder, with a record of the problems. Git ignores that folder.
- **List.** `triage` lists the problems of this open and of the kept records. It changes nothing.
- **Mend.** `triage <id>` offers ordinary `edit` steps, which the caller runs. Undo, proposals and the caller policy work as they do now. There is no new operation, and no second way to write a font.

## What happens today

Tried on 22 December 2026. The rows marked B were run with the `stemma` binary on a folder; the others through the store and the session, on fonts in memory.

| Case | The open says | After one save with no edit |
|---|---|---|
| A number that cannot be read (B) | 1 problem | The old text is in no file. The next open says nothing. |
| The same, with a checkpoint made first | 1 problem | The same: a checkpoint saves first, and holds the font as read. |
| A listed `.glif` is missing (B) | 1 problem | The glyph leaves `contents.plist`. |
| That file put back after the save (B) | nothing | The next save deletes it. |
| `proof/samples.json` is not JSON | 1 problem | It is written over. |
| An MCP client proposes an edit, then saves | not told | The edit waits for review, but the old number is written over at once. |
| Settings that are not JSON (B) | the open is refused, and the message does not name the file | Nothing is written. |

A save also drops things that no open reports (found by Fable's review of this plan, 22 December 2026, with the binary): comments in a `.glif`, in the plists and in the designspace, and attributes that Stemma does not know. The [UFO guidelines](https://unifiedfontobject.org/guidelines/) (read 22 December 2026) say that a tool in the native format "must not remove data from a UFO or any of a UFO's files without informing the user".

Two faults are mended first, apart from this plan: the deleted file, and number readers that take `1OO` in a plist for 1 and a code point `00G1` for U+0000.

## What triage lists

Three sources, joined by problem id:

- **This open's report:** exact, but gone in the next session.
- **The kept records:** what earlier opens found.
- **A read of the files without a session,** `stemma triage PATH`, for a font that will not open. It names every file that cannot be read, not only the first.

`triage` is a command of its own. `check` judges the drawing as it is now, and CI fails on its warnings under `--strict`; old reading problems there would fail builds for another reason. `help` and `man` print documentation, and `find` returns parts of glyphs. From `landmarks` it takes the way of offering a `repair` step.

The list is grouped by kind, with what is lost first, and is cut at 20 lines with a count of the rest and the line that shows them. Each place has a state:

- **Open:** it has a value to mend, and still holds the one the open used.
- **Mended:** it now holds another value, or what it was on is gone. Worked out on each run.
- **Settled:** the designer said that the value is right after all, with `triage settle <id>`; `triage reopen <id>` takes that back. Only the designer may settle, never the agent, an MCP client or CI, or a model could wave its own problems away. The line is written into the record at the next save when there is no record yet.
- **Kept:** nothing in Stemma can mend it, such as a dropped comment. It is listed with the path of the original and is never open.

`triage --strict` fails on open places only. Records are not in git, so in CI and in a fresh checkout it sees only what that open finds: a bad value that was already saved over is not seen there.

## How a problem is named

A line of the opening report stays as it is, and the save's notice still counts lines (decision of 22 December 2026 in `docs/design/stemma-project-folder.md`). A line now carries **places,** and each place has an id: a glyph with five bad numbers is one line with five places. `triage` lists places.

- **Fields:** `kind`, `file` (from the project's root), `at`, the text that was there and the value used. The record holds the stable ids of the glyph, the master, and the point, anchor or component, never their names, so that a rename does not break it. Names are looked up when the list is shown.
- **`at`** says where in the file as it was read: the attribute or key, and the element it is on, by its id when the file gives one and otherwise by its place in that file. So two components of one base differ.

| Problem | `file` | `at` |
|---|---|---|
| A bad number, code point or lib entry in a glyph | the `.glif` | the element and its attribute or key |
| A bad number in font info, kerning, the groups or the UFO's lib | that plist | the key; for kerning, both sides |
| A listed file is missing | the `.glif` | the glyph that lists it |
| A file is not listed | the `.glif` | none |
| Two glyphs share an id | the `.glif` of the glyph that got a new one | the glyph id key |
| A glyph had no id | its `.glif` | the glyph id key |
| One file is listed for two glyphs | the `contents.plist`, one place for each that lists it so | the glyph that gets a copy |
| Masters differ in units per em, or one has none a font can use | the `fontinfo.plist` of each master whose value changes | the key |
| A UFO of another format | its `metainfo.plist` | the key |
| Point ids or counts that differ between masters, or smart layers that do not match | the `.glif` in each master that differs from the first one, one place for each, so mending one leaves the others' ids | the kind of difference and the glyph |
| Export names that clash, or that no disk can hold | the designspace | the targets that clash, or the instance |
| Settings, samples, a skill, a proposal, a reference or the manifest | that file | the key, and for a skill the tag, tool or operation; none when it is not JSON or the app gives only a sentence |
| What a Glyphs file or a compiled font leaves out or changes | the name of the file that was brought in | what was left out or changed |
| Content that a save drops and no reader reports | the file | none: one for each file |

- **The id** is a SHA-256 of kind, file, `at` and the old text. It is made when a problem is listed or recorded, never while a font opens, since the digest is asynchronous and an open must stay fast. It is stored whole, and a saved script holds it whole. It is shown as `x` and the shortest beginning that is unique in the list, eight digits or more; a command takes any beginning that is unique. Its maker and its parser are in `src/core/`, as for every other id.

## Keeping the original

| Source | When the original is lost | What is left of it today |
|---|---|---|
| `.stemma` in the browser | The first save | Nothing |
| A linked folder, or the binary's folder | The save that writes the folder | Git's copy, if it was committed |
| A UFO or designspace brought in | The copy is changed during the import | The person's own file, untouched |
| A Glyphs file or a compiled font | Parts are not read | The person's own file, untouched |

- **What counts as a loss:** content, not layout. A save of the font as read is compared with the files on disk, as parsed: elements, attributes, keys, values and comments. White space, the order of attributes and another way to write the same number do not count. So a font from another tool that only looks different on disk keeps nothing, and a file with a comment, an unknown attribute, a bad number or a value another master overrides keeps its original. The comparison is of the whole font, because one file's content can come from another: a glyph's writer needs the font around it, and one master's units per em go into every master today.
- **Which files:** those in the UFOs, the designspace, `proof/samples.json` and `settings/`. Files that are only appended to, or that no save rewrites, never count.
- **When:** on the first save after an open that loses something, however it comes about: a save, a checkpoint, an export or an MCP client. Not only in a repair, which is usually too late.
- **Where:** a new folder of the project, `originals/`: the bytes, named by their SHA-256 with the file's own ending, and one record for each open that found something. It is a folder of the project and not of the app: it is in the browser's copy, in a linked folder and in a zip. Stemma adds it to the project's `.gitignore`, also in a project made before, as was done for `vocab/`. So a fresh checkout has no originals and lists only what its own open finds; a source that was committed before the save is still in git. Checkpoints keep using `objects/`. A copy beside the source would show up in other UFO tools, and a checkpoint holds the font as read, so it cannot hold the text.
- **An import** writes a record too, inside the import, since it saves there. It does not copy the source: the person's own file is untouched.
- **Order:** in the browser's store, the kept text is in the same journaled batch as the save. The journal does not cover a linked folder, which is written file by file; there the kept text goes first, by rule and not by the order of names, both in the app's sync and in the binary's write, and a test interrupts each.
- **The layout's home** is `docs/design/stemma-project-folder.md`. The PR that builds this amends it there.
- **Size and removal:** each distinct text once, and only files with a loss. The designer can empty the folder like any other; a folder emptied in a linked copy must stay empty.
- **Privacy:** the originals never reach a repository by themselves. A zip that is handed on does hold them, and the export says so.
- **Glyphs and compiled fonts:** the record holds the file's name, its SHA-256 and what was not read. The file is not copied: it can be large, and a licensed font could be handed on in a zip.

## What a repair is

Existing operations through `edit`. A new operation would change the `edit` tool's list of operations, and so what the model sees. The text of a source file is edited only for a font that will not open; Stemma's part there is to name the file.

| Problem | Step | Who decides |
|---|---|---|
| Coordinate, width, scale, anchor, code point, kerning | `moveNodes` by the difference from the font as it is now, `setWidth`, `setComponentTransform` (refused for a bound component), `setAnchor`, `setUnicodes`, `setKerningPair` | The model when the old text or a checkpoint shows the value (`1OO` is 100), otherwise the designer |
| Font info, a lib entry, an advance height | An operation where there is one, otherwise the file | The designer |
| A glyph's file is missing | Before a save, put it back and open again. After one, `restoreGlyphs` from a checkpoint or from the file the person found. `triage` builds the step when it is asked, since it holds every master's layer and goes stale | The model when there is a source, otherwise it is drawn again |
| An axis limit or a master's place in the designspace | `setAxis` for the limit, the file for the place | The designer |
| A repeated glyph id | Mended on reading; a link may mean the wrong glyph | The designer |
| Point ids that differ between masters | `renamePoints`, which always proposes | The designer |
| Other counts of points or paths | Drawn again | The designer |
| Settings that are not JSON | The file. Defaults could loosen the review threshold | The designer |
| Parts of a Glyphs or compiled font that are not read | None. Keep the source | Nobody |

**When nothing shows the right value, the model asks the designer.** This works wherever Stemma runs, the app included. `triage <id>` then gives a question in place of a step: the place, the old text, the value used, and the values of the other masters to compare with. In the app the chat puts it with its `ask` tool, and the answer becomes the edit. An MCP client and the shell get the same question as text. CI only lists the problem.

The agent edits or proposes as settled decision SD3 says, and an MCP client always proposes. Undo gives back the font as read, never the bad text, which stays in the record; `triage <id>` prints the path of the kept file. Tried in memory: `moveNodes` set the point in one master and left the other alone, `restoreGlyphs` put a glyph back from its original `.glif`, and undo took each back.

## Doors

| Door | List | Mend | What the chat's model sees |
|---|---|---|---|
| Shell and the app's command box | the `triage` command | `edit` | unchanged |
| CI | `triage --strict` | refused, as now | unchanged |
| MCP | a read-only extra tool, as `picture` is | `edit`, as a proposal | unchanged |
| The chat's model | the `triage` command, through the way to run any command that #875 plans | `edit` | changes, so it needs a recorded paid run |

## Example

Proposed output, not run.

```
$ stemma Brisa.stemma -e triage
x3f9a2c1e  n in Light: the x of n/Light/p1/n2 was 1OO and is now 0   saved, original kept
x81b04d77  o in Bold: listed, but the file is missing                 not saved yet

$ stemma Brisa.stemma -e 'triage x3f9a2c1e'
had       x="1OO"        now 0
suggests  100, reading the letter O as zero
repair    edit [{"op":"moveNodes","glyph":"n","master":"Light","args":{"ids":["n/Light/p1/n2"],"dx":100,"dy":0,"keepHandles":false}}] -- Set the x of n2 to 100
```

## Build order

1. **Problems get places and ids** (Deep: `src/core/` and every reader). Nothing changes for a person: the report's lines and the save's count stay. If the shared-path warning fires, the id's code in `src/core/` goes first in a PR of its own. Tests: every maker of a problem in the table gives its places, two components of one base differ, ids are equal across two opens, 131,070 places have as many ids, and an open is no slower.
2. **Keep what a save would lose** (Deep: a format). **It needs a short plan of its own first,** which settles where the font as read comes from on each path (the app's worker, the binary's store, which does not remember it, and an edit made before the first save), what the first save then costs on 3,000 glyphs, how the folder is emptied, and what `save --as` copies: today it would take the folder along. Tests: the kept bytes are identical for each kind of file, also through a checkpoint, an export and an MCP save; a second save adds nothing; layout alone keeps nothing; a save interrupted in the store, in a linked folder and in the binary; the budget on a large font.
3. **`triage`, `triage <id>`, `triage settle` and `triage reopen`** (Standard). It first settles what happens to a point id that a later edit gave to another point, in an older record. `ask` takes two to six choices, so `triage <id>` gives the values to choose from. Tests: the list before and after a save, after a rename and after a mend; the agent and an MCP client may not settle; the model view's hashes are unchanged. Evals: open a broken font, run the offered step, then check the point's position, the other master and undo; `evals/run.mjs` needs a way to start from a broken font. The new words go in the glossary.
4. **`stemma triage PATH`** for a font that will not open (Standard). Tests: every bad file is named, and the folder is unchanged byte for byte.
5. **The chat** (#875, Deep). The chat's model runs `triage` like every other command. Built as soon as step 3 is, with the paid run before it merges. Evals: a clear value is mended, an unclear one is asked about and not guessed.
6. **MCP** (Standard). It may need no tool of its own once #875's reaches it. Tests: list, propose, save, open again, and an eval case as the MCP caller; the model view's hashes are unchanged.

## Decisions

- **2026-12-22. Stemma gets triage commands, and a way for a model to fix a problem without destroying the source file (Kim, #872).**
- **2026-12-22. Originals live in a folder of the project that git ignores (Kim's choice, #872).** Kim sees them as files of the project and not of the app. The other choice was the project's history, which git commits. The cost is that a fresh checkout has none.
- **2026-12-22. A save keeps the original whenever opening changed or left something out (Kim's choice, #872).** The other choices were only when a repair runs, which is often too late, and every file a save rewrites. Fable's review then showed that comments and unknown data are left out without a word, so they count. Changed layout does not: keeping every file a save rewrites is what Kim turned down.
- **2026-12-22. When nothing shows the right value, the model asks, also in the running app (Kim's choice, #872).** The other choices were to propose every repair, or to guess and say so.
- **2026-12-22. The chat gets this now and not after the other doors, by being able to run every command (Kim's choice, #872, #875).** Kim wants the chat on a par with any other harness.
- **2026-12-22. A problem has places, and a place has an id (step 1, #872).** Every maker of a problem gives them, from the open on, with the ids of the glyph, the master and the point, anchor or component. The id's maker and parser are in `src/core/problemIds.js`; an open makes none.
  - What an open answers does not show places. They are on each problem, where JSON, a copy and a comparison do not see them, so no line, count or command output changed. This was compared with the base on every kind of problem, from the app, the binary, its JSON, MCP and a folder read again, and for folders, Glyphs files and a compiled font.
  - A difference between masters is one place for each master that differs from the first. The first differing master alone, as this doc had it, would have given a new id when that one was mended.
  - An element without an id in its file goes by its place in the file. A save gives it an id, so a place found again after a save can have another id.
  - Two complaints about one key of a skill, such as its name, have one id between them. Two about its tags or tools each name the tag or tool. A bad number, or a missing glyph id, in a file that one master lists for two glyphs is one fault with one id too. A skill that is taken with a tag dropped is `left-out` or `changed`, not `refused`.
  - The old text is the file's own, also when it is empty or only spaces, though the line says "empty". A Glyphs file's widths and coordinates are the exception: they are read from the `.glif` it was converted to. So is a list or a dictionary where the units per em belong: it is kept as XML in Stemma's own layout.
  - The ids of a difference between masters change when the designspace's sources are reordered, since the first one is what the others are compared with.
  - A renamed glyph gets another file at the next save, and so another id. Step 3 therefore matches a recorded place on its glyph and master, not on its id alone.
  - The copy of the report that crosses to the page costs about 50 ms and 27 MB at 48,000 places (measured in Fable's review).
  - On 3,000 glyphs in two masters, an open with nothing wrong took as long as before and held as much. With 48,000 bad numbers it took about a tenth longer, and each place took about 250 bytes.
