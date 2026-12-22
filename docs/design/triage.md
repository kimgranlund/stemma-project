# Triage: what opening a font found, kept and mended

Status: spec.
Purpose: List what opening a font found, also after a save, keep the text a save would replace, and give a model the steps that mend it.

Asked for by Kim on 22 December 2026 (#872): a general set of command line triage functions, and a function that lets a model fix a problem without destroying the source file.

## In short

- **Keep.** Before a save writes over a source file that it cannot write back as it was, it keeps the original in the project's `originals/` folder, with a record of the problems. Git ignores that folder.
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

The list is grouped by kind, with what is lost first, and is cut at 20 problems with a count of the rest and the line that shows them. A problem is **open** until its place holds another value than the one the open used, or until somebody settles it with `triage settle <id>`, for a value that was right after all. The first is worked out on each run; the second is a line in the record, and CI may not write it. `triage --strict` fails on open problems only, so a mended font passes.

## How a problem is named

One problem is one place: a glyph with five bad numbers has five. The words of the opening report may still put them on one line.

- **Fields:** `kind`, `file` (from the project's root), `at`, the text that was there and the value used. The record holds the stable ids of the glyph, the master, and the point, anchor or component, never their names, so that a rename does not break it. Names are looked up when the list is shown.
- **`at`** says where in the file as it was read: the attribute or key, and the element it is on, by its id when the file gives one and otherwise by its place in that file. So two components of one base differ. A problem that has no single file, such as an id that two glyphs share, uses the glyph file that lost it.
- **The id** is a SHA-256 of kind, file, `at` and the old text. It is stored whole and shown as `x` and the shortest beginning that is unique in the list, eight digits or more; a command takes any beginning that is unique. Its maker and its parser are in `src/core/`, as for every other id.

## Keeping the original

| Source | When the original is lost | What is left of it today |
|---|---|---|
| `.stemma` in the browser | The first save | Nothing |
| A linked folder, or the binary's folder | The save that writes the folder | Git's copy, if it was committed |
| A UFO or designspace brought in | The copy is changed during the import | The person's own file, untouched |
| A Glyphs file or a compiled font | Parts are not read | The person's own file, untouched |

- **What counts as a loss:** a source file that a save is about to write over, and that Stemma cannot write back byte for byte from what it read. The save reads the old file and writes it again as read; when the bytes differ, it keeps the old ones. This one rule covers a bad number, a comment and an unknown attribute, whether or not the glyph was edited, and leaves out every file Stemma wrote itself. A file kind for which this cannot be done is always kept.
- **When:** on the first such save, however it comes about: a save, a checkpoint, an export or an MCP client. Not only in a repair, which is usually too late.
- **Where:** a new folder of the project, `originals/`: the bytes, named by their SHA-256 with the file's own ending, and one record for each open that found something. It is a folder of the project and not of the app: it is in the browser's copy, in a linked folder and in a zip. Stemma adds it to the project's `.gitignore`, also in a project made before, as was done for `vocab/`. So a fresh checkout has no originals and lists only what its own open finds; a source that was committed before the save is still in git. Checkpoints keep using `objects/`. A copy beside the source would show up in other UFO tools, and a checkpoint holds the font as read, so it cannot hold the text.
- **An import** writes a record too, inside the import, since it saves there. It does not copy the source: the person's own file is untouched.
- **Order:** in the browser's store, the kept text is in the same journaled batch as the save. The journal does not cover a linked folder, which is written file by file; there the kept text goes first, by rule and not by the order of names, and a test interrupts that write.
- **The layout's home** is `docs/design/stemma-project-folder.md`. The PR that builds this amends it there.
- **Size:** each distinct text once. A project whose sources another tool wrote may keep one copy of every file a save rewrites; one that Stemma wrote keeps none.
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

The agent edits or proposes as the settled decision says, and an MCP client always proposes. Undo gives back the font as read, never the bad text, which stays in the record; `triage <id>` prints the path of the kept file. Tried in memory: `moveNodes` set the point in one master and left the other alone, `restoreGlyphs` put a glyph back from its original `.glif`, and undo took each back.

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

1. **Problems get fields and an id** (Deep: `src/core/` and every reader). Nothing else changes for a person. Tests: every maker of a problem gives them, two components of one base differ, ids are equal across two opens, and 131,070 problems have as many ids.
2. **Keep what a save would lose** (Deep: a format). The rule above, the record and the kept bytes; the save's notice says where the original is. Tests: the kept bytes are identical for each kind of file, also through a checkpoint, an export, an import's record and an MCP save; a second save adds nothing; a font Stemma wrote keeps nothing; a save interrupted in the store and in a linked folder; the budget on a large font.
3. **`triage`, `triage <id>` and `triage settle <id>`** (Standard). Tests: the list before and after a save, after a rename and after a mend; the model view's hashes are unchanged. Evals: open a broken font, run the offered step, then check the point's position, the other master and undo; `evals/run.mjs` needs a way to start from a broken font. The new words go in the glossary.
4. **`stemma triage PATH`** for a font that will not open (Standard). Tests: every bad file is named, and the folder is unchanged byte for byte.
5. **The chat** (#875, Deep). The chat's model runs `triage` like every other command. Built as soon as step 3 is, with the paid run before it merges. Evals: a clear value is mended, an unclear one is asked about and not guessed.
6. **The MCP tool** (Standard). Tests: list, propose, save, open again, and an eval case as the MCP caller; the model view's hashes are unchanged.

`save --as` makes a copy without the records at first; whether they follow it is settled in step 2.

## Decisions

- **2026-12-22. Stemma gets triage commands, and a way for a model to fix a problem without destroying the source file (Kim, #872).**
- **2026-12-22. Originals live in a folder of the project that git ignores (Kim's choice, #872).** Kim sees them as files of the project and not of the app. The other choice was the project's history, which git commits. The cost is that a fresh checkout has none.
- **2026-12-22. A save keeps the original whenever opening changed or left something out (Kim's choice, #872).** The other choices were only when a repair runs, which is often too late, and every file a save rewrites. Fable's review then showed that comments and unknown data are left out without a word, so they count.
- **2026-12-22. When nothing shows the right value, the model asks, also in the running app (Kim's choice, #872).** The other choices were to propose every repair, or to guess and say so.
- **2026-12-22. The chat gets this now and not after the other doors, by being able to run every command (Kim's choice, #872, #875).** Kim wants the chat on a par with any other harness.
