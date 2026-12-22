# Originals: what a save would lose, kept

Status: spec.
Purpose: Settle how a save finds what it would lose of the files on disk, where it keeps them, what that costs, and in which order it is built.

Step 2 of `docs/design/triage.md` (#872), which holds Kim's two decisions on it: where originals live, and when one is kept. Everything below was measured or read on 22 December 2026, on main at `c0bc7459`.

## In short

- The first save after an open compares two things: the files on disk, and the same files as Stemma would write them **with no edit.** What the first has and the second lacks is lost. The font with its edits is never compared.
- A file that loses something is copied to `originals/` in the same journaled batch as the save, with one record for each such save.
- Another way to write the same thing is no loss. Of the 119 source files in the repo's two fonts written by fontTools, a save rewrites 115 and would keep 2, both for one fault that can be mended first.
- When Stemma wrote the files, the cost on 3,000 glyphs is about 20 ms. When another tool did, it is about 1 to 1.5 s, once.

## Where the font as read comes from

| Path | The bytes on disk | The font as read |
|---|---|---|
| The app's worker | In memory since the open (`savedState` in `src/store/project.js`), while the save token says that nobody else saved | The font the store holds since the open (`held` in `src/store/store.js`) |
| The same, after another tab saved | Read again | Read again from them |
| The binary | Its memory store, filled from the folder at the open | The font the open answered with. The store does not hold it today; it keeps a reference until the first save |
| A linked folder | The browser's copy, as for the worker. A file that changed in the folder since is a conflict, and is not written | As for the worker |
| A UFO or designspace brought in | The person's files, in memory during the import | The font the import has just read |
| `save --as` before any save | The copy's files, which are still the originals | Read again |
| A Glyphs file or a compiled font | None to compare | The report says what was not read |

- **An edit before the first save** changes neither side. Tried on the sample font with a bad number in `n`, a comment in `o`, the number mended and `v` made wider: against the font as read, `n` and `o` lose something; against the edited font, `v` would too.
- **A mend does not hide a loss.** The number was `1OO` and is now 100, so the file is kept and the place counts as mended.
- **When it runs:** on the first save of each open that lands, and never again for that open. After it, every source file is as Stemma writes it: a saved font, opened and saved again, had no file rewritten in any of 11 fonts. The mark that #883 puts on each open (`font.project.opening`) says which open a save belongs to. A save that fails leaves the check to the next one.
- **If the comparison itself fails,** the save goes ahead and keeps every file that it replaces.

## What counts as content

Compared are the UFOs, the designspace, `settings/` and `proof/samples.json`; no other file is rewritten from what a reader made of it. A file is read into places with values, and each one the old file has must be in the new one. So what Stemma adds never counts, such as ids, a width of 0, or a code point that only the other master had.

| Does not count | Counts |
|---|---|
| White space between elements | White space inside text: a note, a string, a name |
| The order of attributes, of a dictionary's keys and of elements of different kinds | The order in a list, and of contours, components, points, anchors and code points among themselves |
| Off-curve points at the start of a closed contour, moved to its end | Another on-curve point as the start |
| `600.0`, `6e2`, `+600`, and a difference below the sixth decimal, where Stemma's writer rounds | Any other number, and text that is no number |
| A default written out, such as `smooth="no"` or `xScale="1"` | An attribute, element or key that is gone |
| The `creator` in `metainfo.plist` and the format number of a designspace | The UFO's format number, comments and processing instructions |
| Stemma's own names in their spelling before format 2 | Any other value under a `com.stemma` key, such as a glyph id that was replaced |
| A point's identifier that Stemma replaces, when nothing in the file refers to it (question 4) | One that `public.objectLibs` names |

- **Sources:** the [GLIF spec](https://unifiedfontobject.org/versions/ufo3/glyphs/glif/) (read 22 December 2026) calls a closed contour "a cyclic list of points, with no predominant start point", gives the defaults, and does not say that the order of contours and components matters to each other. An on-curve start still counts, because masters are matched by it.
- **Rounding:** one fixture holds `480.20000000000005`. Compared exactly, 2 more of the 119 files would be kept, for that alone.
- **JSON** is compared by key and value. A file that is not JSON is lost when the save writes over it. Samples were not tried.
- **Files a save removes:** compared as if they were empty, but only when the font as read would not write them either. A deleted glyph is an edit.

**Tried on:**

| Font | Source files | Rewritten | Kept | Why |
|---|---|---|---|---|
| `test/fixtures/external`, by fontTools | 23 | 19 | 1 | The designspace's source `name` |
| `test/fixtures/export`, by fontTools | 96 | 96 | 1 | The same |
| Both, saved and opened again | 119 | 0 | 0 | |
| The nine `.glyphs` fixtures, imported and saved again | 319 | 0 | 0 | |

Small changes to the first font, one at a time, gave the table above: a comment, an unknown attribute, a bad number, another units per em or another glyph order each kept one file, and changed layout kept none. **No UFO from RoboFont, Glyphs or a real family is on this machine,** so how many files such a font keeps is not known. The first PR that compares must try some.

**Four values are lost that Stemma could keep.** That is better than an original:

- The `name` of a designspace's source becomes the style name. fontTools writes one in every designspace, so this one is mended first.
- A default layer with another name than `public.default` is renamed.
- One master's glyph order is written into every master.
- A curve with one handle becomes a `qcurve`.

Until the other three are mended, they keep an original.

## What the first save costs

3,000 glyphs in two masters with 48 points each: 6,011 source files, 12 to 17 MB. Node 24 with files in memory, one glyph edited. The browser's storage was not measured.

| Who wrote the files | The save today | More, font held | More, read again | Kept |
|---|---|---|---|---|
| Stemma | 0.2 s (0.3 to 0.5 s cold) | 19 ms | 0.4 s (0.6 s cold) | 0 |
| Another tool, nothing lost | 0.1 s (0.25 s cold) | 0.9 s (1.4 s cold) | 1.1 s (1.8 s cold) | 0 |
| Another tool, a comment in every glyph | 0.1 s (0.2 s cold) | 0.9 s (0.9 s cold) | 1.1 s (1.3 s cold) | 6,000 files, 11 MB |

- **Memory:** the whole process peaked at 270 to 410 MB without the check, 300 to 425 MB with the font held, and 360 to 550 MB with it read again. That is why it is held.
- **Where the time goes:** about half is parsing both versions of each rewritten file, the rest is comparing them.
- **What gives:** nothing is skipped and no file is kept unseen. The time grows with the files that are rewritten, and writing 6,000 of them to a folder took longer: 2.6 s. With 20,000 glyphs that another tool wrote, comparing took 5.5 s; for 65,535 that makes about 18 s (an estimate). In the app it runs in the worker, so the canvas stays free and the save takes longer to finish. In the binary it is a wait, once.
- **An import** of that font takes 0.7 s today. Its comparison is to run with the deferred copy, after the import has answered, so that opening is no slower.

## Where in the save

| Where | Order | A stop |
|---|---|---|
| The browser's store | Kept files and record are in the save's own batch | Before the journal is ready: all undone, and the sources are still the originals. After it: all finished by the next open or save. Both tried |
| A linked folder and the binary's folder, which have no journal | `originals/.gitignore`, the kept files, the record, then everything else, removals last | Before the record: the sources are untouched, and the next save keeps the same files under the same names. Among the sources: each replaced one is in `originals/`, and the next open finds what is left |

- The order in a folder is a rule in `syncToLinked` (`src/store/storeLinked.js`). Today it comes out right only because `originals` sorts before `sources`. The binary writes what the sync gives it, in that order.
- **A half-written original** is a lasting conflict in the sync today (tried). A file whose bytes do not match its name is written again instead.
- **With #886:** a save first finishes or undoes the one before it, then compares. After a finished one nothing is lost any more; after an undone one everything still is. The check drops the font it held and reads again.
- **With #883** (read, not run): the font as read is written with the same folder names as the save. A file shared by two glyphs stays with the first, and `contents.plist` is kept, since it named that file for both.

## The folder

```
originals/
  .gitignore               one line: *
  <sha-256>.glif           the file as it was, with its own ending
  <ulid>.json              one record for each save that lost something
```

- **Git:** the folder ignores itself, `.gitignore` included (tried with git). The project's own `.gitignore` is not touched, so a project made before needs nothing, and a conflict in that file cannot let an original into a commit.
- **A record** holds `version`, `id`, `t`, and:
  - `from`: the name and SHA-256 of a Glyphs file or a compiled font that was brought in, or null.
  - `files`: `file`, `sha256`, `kept`, and `lost`, the first three places lost and how many more. `kept` is false for an import, where the person has the file.
  - `places`: those of step 1 that the open changed or left out, with their ids, and one of a new kind, `dropped` (PR 3), for each file that lost something no reader reports. Its old text is the file's SHA-256, so a second loss in the same file has another id. A place is about 300 bytes, and a font can have 131,070. A record holds 5,000 (1.5 MB) and a count; the kept files hold the rest.
  - `settled`: the ids the designer settled, by this rule:
    - **A place with an old text** can always be settled. The text is part of the id, so another text is another problem and the settle goes stale by itself.
    - **A place without one** (a missing or refused file, masters that differ) keeps its id when the fault changes. It can be settled only in the record that lists it, since a record does not change. The same id in a newer record is open again.
    - **One that has no old text and is in no record** cannot be settled. `triage settle` refuses and says why: nothing would show that the fault is now another one.
- **Who makes it:** the store. It knows the files. The places come from the open's report, which the file service holds in the app and in the binary (`src/store/fileSave.js`); it sends them with each save until one lands. In an import the store has both.
- **No record without a loss.** Every open finds again what a save does not change, such as masters whose points differ. `triage settle` writes one when there is none, for a place with an old text.
- **A second loss of the same file** adds the new bytes and a new record. The same bytes are stored once. When one id is in two records, the newer one counts.
- **Emptying:** nothing leaves by itself (question 1). `triage empty` removes the folder, after saying how many open places go with it. Only the person may, as with `storage free`. It is built with the `triage` command in step 3. A person can also delete the folder on disk. Today the sync writes such a file back (tried): under `originals/`, a file that the last sync wrote and that is gone from the linked folder goes from the store too.
- **`save --as`:** the copy leaves `originals/` with the project it came from, as it leaves the history. Today it would take it along (tried). A copy made before the first save loses text in its own first save, and keeps that itself; the project it came from is not changed.
- **A zip** holds the folder (question 2), and one that is opened again still has it.
- **A checkpoint** saves first, so its save keeps the originals. A restore changes nothing in the folder: the checkpoint holds the font as read.
- **Two tabs:** the first to save keeps the originals. The second sees another token, reads the files again and finds nothing lost.
- **A folder without `stemma.json`:** the store takes a kept designspace for the font's, and the open fails (tried). `findSources` skips `originals/`.

## What is told

- **The person,** in the first save's notice, after the line that is there now: "2 things changed or left out on opening are now saved that way. 3 files are kept as they were in originals/." When only something unreported is lost: "This save left out parts of 3 files that Stemma does not keep, such as comments. They are kept as they were in originals/." A checkpoint or an export passes it on to the next save, as now.
- **The model** gets the same notice in the result of its save. The prompt and the tools do not change.
- **A zip** that holds originals says so in its result.
- **Not told:** changed layout, rounding and replaced identifiers. What an import drops without a report is in its record, for `triage` to list, and not in a line of its own.

## Questions for Kim

The plan is written on A each time.

1. **When do originals go?** **A (recommended): when you empty them.** A normal font keeps a few files; the worst case above was 11 MB. B: after 90 days, by themselves. The text could be gone when it is missed. C: when all their problems are mended or settled. A dropped comment is never either.
2. **Does a zip hold them?** **A (recommended): yes, and it says so.** A zip is the only backup in a browser that cannot link a folder. Whoever gets it can read the old text. B: no, unless you ask with a flag. C: Stemma asks each time.
3. **What does the first save say?** **A (recommended): one line with the number of files and the folder.** B: nothing, and `triage` lists them. The UFO guidelines ask that a person is told. C: one line for each file.
4. **Does a point's identifier count?** Stemma replaces every identifier that another tool wrote. **A (recommended): only when the file refers to it.** Tried with one on every point of six glyphs: no file is kept. B: always. Then all six are kept, and so is nearly every glyph of a font from a tool that writes them. The spec says that an identifier "should be maintained". C: Stemma keeps them itself, which changes how points are addressed and is a plan of its own.

## Build order

1. **A designspace's source keeps its `name`** (Standard). Waits for nothing. Tests: both fixtures come back with it, a renamed master, a new one.
2. **The comparison, on its own** (Deep). A module in `src/store/` that nothing calls yet. Waits for 1. Tests: each row of the content table, both ways; no file of the fixtures is kept; a saved font keeps none; UFOs from other tools, with the count in the PR.
3. **The store keeps originals** (Deep: a format). The folder, the record, the notice, `save --as`, the zip's line and `findSources`; `docs/design/stemma-project-folder.md` gets the layout. Waits for 2, for both PRs of step 1 and for #883. Tests: the kept bytes are identical for each kind of file, through a save, a checkpoint, an export and an MCP client; an edit is not taken for a loss, and a mend does not hide one; a second save and a second tab add nothing; a stop at every step of the batch; the held font and the one read again give the same verdict; budgets for 3,000 glyphs, by Stemma and by another tool.
4. **Folders without a journal** (Deep). The order, a half-written original, and a folder emptied in the linked copy. Waits for 3, which is safe without it because of the order of names. Tests: a stop at every write, in the app's sync and in the binary; emptied stays empty.
5. **An import's record** (Standard). Waits for 3. Tests: a UFO, a Glyphs file and a compiled font each give one, none holds a copy, and the open is no slower.
6. **`triage empty`** comes with step 3 of `docs/design/triage.md` (Standard). Tests: only the person may, in the store and in both folders.

## Decisions

- **2026-12-22. A loss is what the files on disk have and a save of the unedited font would not write.** Compared with the font being saved, an edit counts as a loss. The font as read is held from the open to the first save, or read again from the same files, which takes longer and more memory.
- **2026-12-22. Content is compared by place and value, not by bytes.** A save rewrites 115 of the 119 files from fontTools, and 2 lose something. What Stemma adds does not count, nor a difference below the sixth decimal.
- **2026-12-22. `originals/` ignores itself with a `.gitignore` of its own.** `docs/design/triage.md` had planned a line in the project's file, as for `vocab/`. That needs a change to every older project, and can be in conflict in a linked folder.
- **2026-12-22. A save that loses nothing writes no record.** The plan had one for each open that found something, which adds a file to every session of a font whose masters differ.
- **2026-12-22. Kept files go in the save's own batch, and first where there is no journal.** Stops before and after the journal was ready were tried in memory: the text was in the source or in `originals/` each time.
- **2026-12-22. A place with no old text is settled only in a record.** Otherwise a settle could hide a later, different fault under the same id. Keeping the file's SHA-256 with the settle was the other choice. It goes stale at every edit of that file, so a glyph whose masters are meant to differ would be asked about after each one, and `check` already judges those.
