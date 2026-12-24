# Originals: what a save would lose, kept

Status: spec.
Purpose: Settle how a save finds what it would lose of the files on disk, where it keeps them, what that costs, and in which order it is built.

Step 2 of `docs/design/triage.md` (#872), which holds Kim's two decisions on it: where originals live, and when one is kept. Everything below was measured or read on 22 December 2026, on main at `c0bc7459`, unless it says otherwise. An **item** is a path in a file with its value, as the comparison sees it. A **place** is a problem's, as in `triage.md`.

## In short

- The first time a save replaces or removes a file that is still as this open read it, two things are compared: the file, and what Stemma would write for it **with no edit.** What the first has and the second lacks is lost. The font with its edits is never compared.
- A file that loses something is copied to `originals/` in the same journaled batch as the save, with one record for each such save.
- Another way to write the same thing is no loss. Of 119 source files written by fontTools, a save rewrites 115 and would keep none.
- When Stemma wrote the files, the cost on 3,000 glyphs is about 30 ms. When another tool did, it is about 0.5 s, up to 0.8 s when every file loses something, and about 3 s for the 44,409 files of Roboto. The save then writes them its own way, so the next open costs what Stemma's own files do.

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

- **An edit before the first save** changes neither side (tried), so it is not taken for a loss, and a mend does not hide one.
- **When it runs:** per file, the first time a save of this open replaces or removes it.
  - **The first save that lands** settles every file written from the font: the sources, the settings and `stemma.json`. One that it finds as Stemma writes it can lose nothing later. One that it has nothing for is not settled (Decisions, 23 December 2026).
  - **A later save** can be the first to replace the rest. Tried with the binary: a `proof/builds.json` that is not JSON survives an edit and a save, and is written over after an `export otf`. So do `settings/collections.json`, `vocab/unknown.json` and the reference records (read, not run).
  - **What the later one reads:** these files do not come from the font, so the font as read is not needed. The file is read again and put through its own reader and writer. If it is not JSON, all of it is lost.
  - `font.project.opening` says which open a save belongs to. A save that fails leaves its files to the next one.
- **If the comparison itself fails,** the save goes ahead and keeps every file that it replaces.

## What counts as content

A file is read into items, and each one the old file has must be in the new one. So what Stemma adds never counts, such as ids or a width of 0. A list may have more in it, but what it had must still be there and in the same order. Lines that a save only adds to a file, as in the history and `.gitignore`, lose nothing.

| Does not count | Counts |
|---|---|
| White space between elements and inside `<data>` | White space inside text: a note, a string, a name |
| The order of attributes, of a dictionary's keys, of elements of different kinds and of the axes in a location; a designspace's source that is a layer, moved after the masters | The order in a list, and of contours, components, points, anchors and code points among themselves |
| Off-curve points at the start of a closed contour, moved to its end | Another on-curve point as the start |
| `600.0`, `6e2`, `+600`, and a difference below the sixth decimal, where Stemma's writer rounds | Any other number; text that is no number; a number in a `<string>`; an integer past 2^53, compared as text, since reading changes it (tried) |
| A code point's zeros and case: `41`, `0041` | Another code point |
| An empty `<outline>`, `<lib>`, `<note>`, `<axes>` or `<instances>` | An empty text, list or dictionary under a key |
| An entity or CDATA for the same characters | A key written twice: the first value is lost (tried) |
| A default of the GLIF or designspace spec written out, such as `smooth="no"`, `xScale="1"` or an axis's `hidden="0"` | An attribute, element or key that is gone |
| The `creator` in `metainfo.plist`, a minor format of 0, the format number of `stemma.json`, and that of a designspace or a `.glif` that goes up or stays | The UFO's format number; that of a designspace or a `.glif` when Stemma writes an older one, as for a `.glif` of format 3; and a `.glif`'s format 1, also as `1.0`, when it holds what only that number tells how to read: an anchor as a contour of one move point, or a curve after more than two off-curve points |
| The version of a plist, the XML declaration, and a doctype with no declarations of its own | Comments and processing instructions, also inside a `<key>`, and a doctype with declarations |
| Stemma's own names in their spelling before format 2 | Any other value under a `com.stemma` key, such as a glyph id that was replaced |
| A point's identifier that Stemma replaces, when nothing in the file refers to it | One that is a key or a text in the file's own lib, such as in `public.objectLibs` |

- **Sources:** the [GLIF spec](https://unifiedfontobject.org/versions/ufo3/glyphs/glif/) (read 22 December 2026) calls a closed contour "a cyclic list of points, with no predominant start point" and gives the defaults. An on-curve start counts: it matches masters.
- **Format 1:** in [GLIF 1](https://unifiedfontobject.org/versions/ufo2/glyphs/glif/) (read 22 December 2026) more than two off-curve points before a curve are "a series of cubic bezier segments", by the Super Bezier algorithm. GLIF 2 allows "zero, one or two". Stemma writes the same points as format 2.
- **What the shared parser cannot see,** so nothing is said (each tried): a declared encoding other than UTF-8 where the bytes are UTF-8 too; all but the last of an attribute written twice, which XML does not allow; and `&#13;`, which Stemma writes back as a bare carriage return, and another reader takes for a line feed.
- **The parse:** `parseXML` in `src/formats/xml.js` skips comments and processing instructions. An option, off for every reader, keeps them. The comparison works on that XML, since a dictionary holds a key once.
- **Lists** are matched in order, and exactly in two cases of any length: when the new list only has more in it, and when it is the old one with entries taken out. Any other list is matched exactly up to 500 changes, an entry gone and an entry added each being one. Past that, entries are matched by how they are spelled. A name that is still there and in its order is then not listed, if it is in the list once. An entry that is there twice, or one that is now spelled another way, such as a number, or a dictionary with one more key or its keys in another order, can be listed beside what is lost. It is never listed when nothing is.
- **JSON** is compared by key and value, and a key written twice loses the first value here too.
- **A file that is no UTF-8** is lost whole when it changes, since such a byte reads the same on both sides.
- **Files a save removes** are compared with what Stemma would write for them with no edit, or with nothing when it would write none. So a glyph with a new name keeps its old file when that had a comment. The files of a deleted glyph are left out: what is in them goes because the person deleted it.

**Tried on:**

| Font | Files | Rewritten | Kept |
|---|---|---|---|
| `test/fixtures/external` and `test/fixtures/export`, by fontTools | 119 | 115 | 0 |
| The same, saved and opened again | 131 | 0 | 0 |
| The nine `.glyphs` and two `.glyphspackage` fixtures, imported and saved again | 538 | 0 | 0 |

**On UFOs of other people** (read from GitHub on 22 December 2026; the commits are in the pull request):

| Sources | Source files | Rewritten | Kept | Mostly for |
|---|---|---|---|---|
| Roboto, 14 masters | 44,440 | 44,409 | 27 | the default layer's name; glyphs in the order that have no drawing |
| Hack, by Glyphs, UFO 2 | 6,449 | 6,445 | 4 | the UFO's format number |
| Amiri Latin | 2,013 | 2,013 | 4 | glyphs in the order that have no drawing |
| Mutator Sans, eight designspaces | 1,934 | 1,506 | 53 | the default layer's name; the glyph order |
| Fira and Inknut Antiqua, by Glyphs, UFO 2 | 29,044 | 29,030 | 7,807 | anchors as format 1 has them |

None of the 51,237 `.glif` files of format 1 in these and four sets of test data has more than two off-curve points before a curve. They showed four false alarms that the rules above now leave out: a kerning value that rounds up at the sixth decimal, the format number of a `.glif`, the order of the axes in a location, and an empty `<instances>`.

**Four values are lost that Stemma could keep,** which is better than an original. (A fifth, a default layer with another name than `public.default`, has been kept since #965; the tables above are from before.) They keep an original until they are mended: a glyph order that differs between masters, a curve with one handle, which becomes a `qcurve`; the anchors of a UFO 2, which stay contours of one point (the GLIF spec lets a tool turn them into anchors); and the names in `public.glyphOrder` of glyphs without a drawing.

## What the first save costs

3,000 glyphs in two masters with 48 points each: 6,011 source files, 12 to 17 MB. Node 24, files in memory, with the comparison as it was built.

| Who wrote the files | The save today | More, font held | More, read again | Kept |
|---|---|---|---|---|
| Stemma | 0.2 s | 13 to 31 ms | 0.3 to 0.5 s | 0 |
| Another tool, nothing lost | 0.1 s | 0.4 s | 0.6 to 0.8 s | 0 |
| Another tool, a comment in every glyph | 0.1 s | 0.4 to 0.6 s | 0.7 to 1.0 s | 6,000 files, 11 MB |

- **As the store does it** (23 December 2026, on a busy Mac, five runs of each). The save without the check took 0.13 to 0.18 s.

  | Who wrote the files | More, font held | More, read again |
  |---|---|---|
  | Stemma | 28 to 40 ms | 0.4 to 0.5 s |
  | Another tool, nothing lost | 0.5 s | 0.8 s |
  | Another tool, a comment in every glyph | 0.7 to 0.8 s | 1.0 to 1.2 s |

  This is more than the trial below, whose own script took 0.4 s more for another tool's files on the same day.

  The process peaked at about 590 MB for another tool's files, 600 MB with a comment in every glyph, and 370 to 390 MB without the check. Most of it is garbage not yet collected. With the heap held to 160 MB it peaked at 366 MB with nothing lost, and the save took as long; with a comment in every glyph at 405 MB, and the save took 1.1 to 1.4 s. Held to 120 MB, that last case ran out of memory in one run of two.
- **In a browser** (23 December 2026, Chromium 160 without a window, the store in its worker, 6,016 files brought in from a folder). The whole first save, not only what is more:

  | Who wrote the files | Without the check | As the store does it |
  |---|---|---|
  | Another tool, nothing lost, just brought in (three runs) | 3.7 to 3.9 s | 4.1 to 4.2 s |
  | The same, reloaded and opened again (two runs) | 2.8 to 2.9 s | 3.4 s |
  | Another tool, a comment in every glyph, just brought in (three runs) | 3.6 to 3.8 s | 6.6 to 7.5 s |
  | The same, reloaded and opened again (two runs) | 2.7 to 3.0 s | 5.8 to 6.2 s |

  The page did not wait: no gap between frames was over 17 ms. A later save took 30 to 43 ms either way. A save already writes 32 files at once. With a comment in every glyph it took 18.2 s one file at a time, 6.6 s with 8 at once, 6.4 to 7.0 s with 32 and 6.4 s with 128 (one run each, four with 32). Hashing the files side by side saved nothing either. So neither changed.
- **Memory,** in the trial before it was built: the process peaked at 300 to 425 MB without the check, 305 to 325 MB with the font held, and 360 to 390 MB with it read again. So it is held.
- **3,400 glyphs in 14 masters,** in Node, measured in the review of 23 December 2026: the whole save took 4.7 s with nothing lost and 6.6 s with a comment in every glyph, against 1.1 s without the check. The process peaked at about 2 GB with it and without.
- **Large fonts:** comparing Roboto's 44,409 files (3,409 glyphs in 14 masters, 71 MB) took 2.3 to 3.2 s. For 65,535 glyphs in two masters that makes 7 to 9 s (an estimate). The binary waits, once, and says so on stderr after a second.
- **Long lists:** the glyph order of each master, in `lib.plist` (23 December 2026, on a busy Mac):

  | Glyph order | One master | Fourteen |
  |---|---|---|
  | 3,000 names, 60 gone | 17 to 31 ms | 0.24 s |
  | The same, and as many added elsewhere | | 0.28 s |
  | 3,000 names in quite another order | 40 to 47 ms | 0.6 to 0.8 s |
  | 5,000 names, 100 gone | 28 to 49 ms | |
  | 65,535 names, 1,311 gone | 0.4 to 0.6 s | |
  | 65,535 names in quite another order | 0.6 to 0.7 s | |

  3,000 dictionaries with 60 gone take 0.1 s, and 65,535 in quite another order 2.5 to 3.5 s.
- **Later syncs:** a sync reads and hashes every file on both sides. With 6,000 originals it took 3.4 to 5.3 s, and 1.8 to 2.5 s without. So a kept file whose name and size are right is taken as there, unread, which took 0.04 s. Its name is its digest, nothing rewrites it, and a half-written one is shorter. Damage of the same size shows when `triage` opens it. Records, `emptied.json` and `.gitignore` can change at the same size, so they are read. The store also drops their bytes from its memory after a save.
- **An import** compares in a request of its own, after the open's other reads. With a comment in every glyph of 3,000 that request took 0.5 to 0.6 s in Node, up to 1.1 s when the Mac was busy, and for a Glyphs file or a compiled font 1 to 2 ms (23 December 2026).

## Where in the save

| Where | Order | A stop |
|---|---|---|
| The browser's store | Kept files and record are in the save's own batch | Before the journal is ready: all undone, and the sources are still the originals. After it: all finished by the next open or save. Both tried |
| A linked folder and the binary's folder, which have no journal | `originals/.gitignore`, the kept files, the record, then everything else, removals last | Before the record: the sources are untouched, and the next save keeps the same files under the same names. Among the sources: each replaced one is in `originals/`, and the next open finds what is left |

- **The order in a folder** is a rule in `syncToLinked` (`src/store/storeLinked.js`), as for checkpoints, and the binary writes in the order the sync gives. By name, sources in `Masters/` or beside `stemma.json` would go first (tried).
- **A half-written original** is a lasting conflict in the app's sync (tried); since #907 the binary writes whole files, except where a rename is refused and it writes in place. So a file whose bytes do not match its name is written again, by the save and by the sync, before the source it is of is replaced, and one that is whole is never written over.
- **With #886,** a save first finishes or undoes the one before it, then reads the font again and compares.
- **Since #883** (read, not run), the font as read is written with the same folder names as the save. A file shared by two glyphs stays with the first, and `contents.plist` is kept, since it named that file for both.

## The folder

```
originals/
  .gitignore               one line: *
  <sha-256>.glif           the file as it was, with its own ending
  <ulid>.json              one record for each save that lost something, and one for an import (of UFOs only when something was lost or changed)
  emptied.json             the ids of the records that were emptied
```

- **Git:** the folder ignores itself, `.gitignore` included (tried). That file is written whenever it is absent or is not `*`.
- **A record** holds `version`, `id`, `t`, and:
  - `from`: the name and SHA-256 of a Glyphs file or a compiled font that was brought in, or null. The name has no path. A `.glyphspackage` is a folder, so its SHA-256 is null.
  - `files`: `file`, `sha256`, `kept`, and `lost`, the first three items lost and how many more. `kept` is false for an import, where the person has the file. When the comparison failed, `lost` is null, and every replaced file is there.
  - `places`: those of this open's problems that are `altered`, whatever their kind, since a skill's `left-out` tag is lost by no save; and one of a new kind, `dropped`, for each file with a lost item that none of them explains. Its old text is the file's SHA-256, so a second loss has another id.
  - `settled`: ids, each settled or reopened at a time, as below.
- **Which place explains an item:** one in the same file with the same key or attribute and the same old text, or one for the element or entry the item was in. A missing file explains its line in `contents.plist`.
- **At most 5,000 places** (1.5 MB), since a font can have 131,070. First the settled ones, then those with an old text, the other `altered` ones and `dropped`, each in the report's order, and a count of the rest.
- **Who makes it:** the store. The places come from the open's report, which the file service (`src/store/fileSave.js`) sends with each save until one lands.
- **A second loss of the same file** adds the new bytes and a new record. When one id is in two records, the newer one counts. A save without a loss writes none.
- **Settling.** `triage settle` and `triage reopen` write into the newest record at once, or make one when there is none. Each has its time, and for one id the later one wins, whichever record or copy it is in. A linked folder gets it with the next sync.
  - **A place with an old text:** the text is part of the id, so the settle goes stale by itself. A new record carries the id over from the one before while the value used instead is the same too, and its place with it. Otherwise the first save would undo a settle made before it.
  - **A place without one** (a missing file) keeps its id when the fault changes. Its settle goes into the record that lists it, and is never carried over. While an open still finds it, it is open and cannot be settled: `triage settle` says to save first.
  - **A place that is not `altered`,** such as masters whose nodes differ or a refused proposal, is in no record and cannot be settled. `triage` lists it only: one line for each kind, with the count and the command that shows them. `check` judges the masters.
- **Emptying:** only `triage empty` removes originals from the store after saying how many open places go with them. Only the person may, as with `storage free`. It holds the project's lock, as a save does, and adds the ids of the records to `emptied.json`.
  - **Only the list removes.** In each copy, the records that it names go, with the kept files that they named and that no record left in that copy names. The files go before their record, so that a copy can finish its own list at the next open.
  - What went stays in the store's trash until `storage free`.
- **A sync joins the two folders,** and never removes a record or a kept file because the store has none. It first reads the folder's records and `emptied.json`, takes in what the store lacks and no list names, and then writes; lists and `settled` are merged, never in conflict. Two records of one name that differ in anything else are both kept: one takes a name made from what it says, the same in every copy. So when the app empties a record while the folder has another for the same bytes, made by the binary, that record and the file stay.
- **An older zip or copy** opened where the list is loses the listed records again, and the open says how many were not brought back. A zip opened as a new project keeps them.
- **Deleted on disk:** `git clean -dX` takes the folder (tried), and a fresh clone has none. So the next sync writes it again. Two paths did not (tried), and step 4 mended them:
  - The binary took it for somebody else's change, and dropped its own copy. Now nothing in `originals/` counts as a change on disk, and a save that is refused still gives the folder back what it had there. It says what was gone and what had been changed. A record that somebody changed stays as they wrote it.
  - Opening the emptied folder in the app moved the browser's copy, with the originals, to the store's trash. Now the new copy takes them over, from every copy of that project in the trash, so an open that stops half way loses none. A copy is known by what is in it, since a project's folder can have any name. When they come from a copy that was there before, the open says how many came back.

  With no other copy, they are gone. The list goes with the folder too, so an emptying in the binary is undone when the app had not read it yet. That is accepted: losing an emptying is better than losing an original.
- **`save --as`:** the copy leaves `originals/` with the project it came from, as it leaves the history.
- **A zip** holds the folder, and one that is opened again still has it. Its note says how many files are in it, and when a record with no kept file, as an import's, quotes old text or names the file the font came from. **A UFO export** leaves it out, also when the designspace is beside `stemma.json`.
- **A checkpoint** saves first, so its save keeps the originals. A restore changes nothing here.
- **A folder without `stemma.json`:** the store takes a kept designspace for the font's, and the open fails (tried). `findSources` skips `originals/`.

## What is told

- **The person,** in the first save's notice, after the line that is there now: "2 things changed or left out on opening are now saved that way. 3 files are kept as they were in originals/. Git ignores that folder; a cloud folder or an upload does not." When only something unreported is lost, it opens with "This save left out parts of 3 files that Stemma does not keep, such as comments." A later save that keeps more says so too.
- **Where a person reads it:** the status line begins "3 files kept as they were in originals/", then says what was saved, because its end is cut and Proof, Grid and Table do not show it. The whole message stands over the canvas in every scene until the person closes it, and so does the first save's line on what was changed or left out on opening when nothing is kept. A zip that holds originals says so there too.
- **The model** gets the same notice in the result of its save, and a zip that holds originals says so in its own. The prompt and the tools do not change.
- **A kept file that somebody changed in the folder** is written again as it was, and the save says how many. The save inside a checkpoint or an export puts it back, and the next save says so. Where no whole copy is left, as between two runs of the binary, it stays as the person left it, and the first save of the open says that too. A part of one, left by a write that stopped, is mended without a word.
- **Not told:** changed layout, rounding and replaced identifiers. What an import drops without a report is only in its record.

## Build order

1. **A designspace's source keeps its `name`** (Standard). Built 22 December 2026 (`docs/design/stemma-project-folder.md`, Decisions). Waits for nothing. Tests: both fixtures come back with it, a renamed master, a new one.
2. **The comparison, on its own** (Deep). Built: `src/store/lostItems.js`, which also says which loss a place explains, and which nothing calls yet, and the option of `parseXML`. Tests: each row of the content table, both ways; no file of the fixtures is kept; UFOs from other tools, with the count in the PR.
   - **`dropped`** joins the kinds of problem in `src/core/` in a small PR of its own (X9), before 3. Built.
3. **The store keeps originals** (Deep: a format). Built: `src/store/originals.js`, called by `saveProject`. The folder, the record, `emptied.json`, the notice, the order in both kinds of folder, `save --as`, the zip's line, the UFO export and `findSources`; `docs/design/stemma-project-folder.md` gets the layout. Waits for 2. What a deleted folder loses is 4's. Tests:
   - The kept bytes are identical for each kind of file, through a save, a checkpoint, an export and an MCP client, also for a file that a later save is the first to replace.
   - An edit is not taken for a loss, and a mend does not hide one. A second save and a second tab add nothing. The held font and the one read again agree.
   - A stop at every step of the batch, and at every write to a folder, with the sources in `sources/`, in `Masters/` and beside `stemma.json`.
   - A UFO export holds no original. Budgets for 3,000 glyphs, by Stemma and by another tool.
4. **Folders, the rest** (Deep), right after 3. Built: `src/store/originalsJoin.js`, called by `syncToLinked` and by an import. A sync that reads no kept file twice, a sync that joins the two folders, the two paths that lost a deleted folder, and a file that has the folder's name. What a list names is not brought back; taking it out of the other copy, and saying how many an older zip did not bring back, come with 6. Waits for 3. Tests: each of them, in the app and in the binary.
5. **An import's record** (Standard). Built: `importRecord` in `src/store/originals.js`, asked for by the store's `recordImport`. Waits for 3. Tests: a UFO that loses something, a Glyphs file and a compiled font each give one, none holds a copy, and neither the open nor its reads are slower.
6. **`triage empty`** comes with step 3 of `docs/design/triage.md` (Standard). Tests: only the person may, in the store and in both folders; an emptying in the binary, and one in the app, both stay emptied after the other syncs; one in the app leaves a record that only the folder has, and its file, though the app's record named the same file; each rule of settling.

## Decisions

- **2026-12-24. An open says how many originals came over from the copy this browser had, and which folder that was opened from (#993, Kim).** Two folders with one project id, such as a folder and the Finder's duplicate of it, give each other what they kept. Kim kept the match by id, so that a project that was moved still gets its own back, and asked for the open to say it.
  - **From where:** the copy in the browser did not know. An import now writes the name of the folder or zip into the copy's `cache/opened-from.json`, which no zip, linked folder or save has. A file of that name in a zip that is opened is dropped. For a copy from before this, or a project begun in the browser, the line leaves the name out. The name is where the browser's copy was last opened from, which need not be where a file was first kept.
  - **When it is said:** whenever the folder lacks a kept file that the copy has, so also when the same folder lost its own, or an old zip is opened again. The same folder with all its originals says nothing.
- **2026-12-23. An import's record, as it was built** (step 5). Where the plan was silent, the choice is the smaller one.
  - **When there is one:** for every Glyphs file, package and compiled font, since `from` is the only place that says where the project came from. For UFOs only when a file lost something or the open changed something: a record with neither would say nothing.
  - **What it says of UFOs:** each of the person's files that the import wrote another way or left out, and that lost something, by its path in the project, with the digest of the person's file. A file that is not under the folder of the designspace is not brought in, as before, and the record does not name it.
  - **A project that is opened,** from a folder, a linked folder or a zip, is no import. Its first save compares and records.
  - **When it is written:** the file service asks for it when the open has made its last read, and does not wait. A save of the project writes it first if it is not there yet, so a folder made with `--from` has it. If it cannot be written, the font opens and saves all the same, and the next save tries again. If the page is closed before, there is none.
  - **One that another open overtook** is still a project in the browser, so it has its record. One that was deleted, or whose files were not written, has none.
  - **It names no kept file.** A join passes over its files when it asks which kept files a record still needs. A build from before this counts them, so at worst it brings back a copy whose own record was emptied.
  - **The open is no slower:** both builds in one Node process, turn about, 12 runs of each for 3,000 glyphs in two masters on a busy Mac. Bringing in UFOs took 927 ms before and 887 ms after (medians), a Glyphs file 1,170 and 1,128 ms, and a compiled font 213 and 214 ms. Reading the files after it took 4 to 11 ms with both. The budget test holds that nothing is compared by then, with limits several times what this Mac takes.
  - **The save token stays as it is,** as when a sync takes something in. The store adds the record to its own listing, so the first save after a compiled font still lists nothing.
- **2026-12-23. A file called `originals` stops a save that has something to keep, before it writes.** In a linked folder, that is. The message names the file and says to rename or move it. A second place would have to be known to the zip, the copy, git's line, the emptying and every reader, for a name that is hardly ever taken. A save with nothing to keep goes ahead. The copy of a linked folder leaves the file out and the open says so: with the file in the copy, renaming it on disk would not have helped. The app's own save then lands, and its sync writes nothing to the folder while a source with a copy to be kept would be replaced there. A project from a zip has the file as `originals-1`, or the next free number, and the open says that too. A project that is in the browser already, where nobody can rename a file, gets the same from the first save that has something to keep, and that save says so. When that project is linked to a folder that has the same file, the folder gets no second one. The name counts in any case, since many disks take `Originals` for the same.
- **2026-12-23. A sync looks at a kept file's stamp, and reads it only when that is another.** The stamp is its size and its last change (in the binary also its inode, and the change time, which a kept date does not hide). It is noted at the end of a sync that found the bytes whole, so a sync that stops notes none, and an open starts with none. The app cannot see other bytes of the same size under the same date. So a kept file whose source is about to be replaced is read whatever its note says. For 3,000 kept files Chromium 160 took about 0.15 s for the stamps and 0.31 to 0.35 s to read and hash them.
- **2026-12-23. How copies are joined.** Nothing yet takes an original out of a copy. A write into the store goes under another name first, and a part of a file is never passed on.
  - **Two records of one name** that differ in more than what is settled are both kept. The one that takes another name keeps its time and gets the rest from its contents, so each copy and each join makes the same one.
  - **An `emptied.json` counts as far as it can be read,** in a save as in a join: an id that is no text is passed over, and the others count. What else it says stays when ids are added. One of a later version, of another shape or no JSON is left as it is; only a part of one, left by a write that stopped, is written over.
  - **A record with words after it is no longer the record,** so both are kept. Only a text that is no JSON and that another one starts with is a part.
  - **A list that a copy lost, or has only a part of, names nothing there.** When no other copy has it, an emptied record comes back. Losing an emptying is better than losing an original.
  - **Every copy of the project in the trash is asked by an open,** also when the person deleted the project and then opens its folder again. The trash is where an open that stopped has left them. The open says that they came back (Kim, 23 December 2026).
  - **The sync does not renew the save token** when it takes something into the store. Another tab that trusts its listing then keeps the same bytes again under the same name (tried), while a new token would make the next save of this tab read the whole font again.
- **2026-12-23. A sync compares all files before it writes one,** so that it knows which kept files must be whole first. Each file is looked at once more just before it is replaced or removed, since somebody may have saved in between. The binary holds its writes until the sync is done, so it looks again at each write. One that changed stays, and stops the save with a message; the next save takes it for a change on disk. Between that look and the write there is still a moment.
- **2026-12-23. What the store keeps, as it was built** (step 3). Where the plan was wrong or silent, the choice is the one that keeps more or changes less.
  - **A file is settled one at a time:** when a save of this open wrote it, removed it or found it as it would write it. The plan let the first save settle every file of the font. But **a later save can be the first to replace a file of the font,** since a save leaves a file alone that it has nothing for. The case found: a folder `glyphs.{500}` that `layercontents.plist` does not list is not read, and the first save leaves it. An intermediate layer added at 500 then wrote over its `contents.plist` and its glyph. Since #935 that layer takes another folder; the folder of a smart layer has a fixed name, so its `contents.plist` is still such a file. A `kerning.plist` that holds a list or a text instead of a dictionary is not such a file: the first save rewrites it, and keeps it.
  - **The message over the canvas is the page's** (`src/ui/canvasNote.js`), and the file service calls it (`tell`) whoever asked for the save or the export. In Chromium at 1280 px the status line had room for 616 px of a message 1,997 px long. The decision on the notice is in [problems-and-diagnostics.md](problems-and-diagnostics.md).
  - **Not compared:** proposals, skills, checkpoints, attachments and session scripts, which are replaced or removed because the person or the session asked for it; and session logs older than `keepSessionsDays` (90 days), which any save removes, asked for or not. They are Stemma's own files, and `history/index.jsonl` keeps a line for each change.
  - **A file that an edit removes is compared too,** except a deleted glyph's. Tried with a comment in every file: a glyph, a master and the family with a new name; a deleted master, smart layer and intermediate layer; and a moved intermediate layer. A glyph is known by its id. Where the files are read again, an id made at that read says nothing, so a glyph that has only such an id never counts as deleted; the others still do. A read makes one when the glyph's file in the default master has none, has another glyph's, is shared with another glyph or is not there, and when that master does not list the glyph. An id that is a list, a dict, a date or data in the file never proves a deletion either, so such a glyph's files are kept when it is deleted.
  - **Nothing in `originals/` makes a save fail.** A record or an `emptied.json` of another shape, or one that cannot be read, is as if it were not there, and is left as it is. When the newest record is of another shape, no settle goes over, since that one may have undone it. A part of a record is passed over.
  - **Stopped after the record and before the sources,** in a folder with no journal, a save leaves a record, and the next one adds a second for the same files. The bytes are kept once. The two cannot be told from a file that was put back and lost its text again, which has to have a record of its own.
  - **The page says which files its open refused.** The readers of `settings/collections.json` and the reference records are not in the store. A refused one is lost whole when it is replaced. So is one that was not read, because the pins or the records changed while the project opened.
  - **Only the names Stemma writes in `originals/` are skipped,** by `findSources` and everywhere else. A person's own folder of that name still opens.
  - **A reference record and the collection pins** are held whole by the session (tried), so rewriting one loses nothing but a key that is in it twice.
  - **When the save token on disk is gone,** the project was brought in again from elsewhere, so it is compared anew.
  - **When the comparison fails,** the save goes on, every file it replaces is kept, and the notice opens with "Stemma could not tell all that this save left out."
  - **A save that landed and then failed** has kept its files, and the next save says so. A checkpoint's save is silent, so there too the next one says it. For a linked folder the line waits until `originals/` has been written there.
  - **`save --as` before the first save** keeps in the copy what the copy lost, and says so. The project it came from is unchanged.
- **2026-12-23. The comparison after its review.** Each of these was silent, or listed what was not lost.
  - **A format number counts when it goes down,** since a newer format can hold what the older cannot. A `.glif`'s format 1 counts for a curve after more than two off-curve points too.
  - **What a `<key>` holds beside its text counts,** and so does a key with no value. An attribute or a comment on the `creator` counts, though the `creator` does not.
  - **An empty `<note>` is no loss,** nor is another spelling of `input`, `output`, `userminimum`, `usermaximum`, `userdefault` or `linkeduservalue`.
  - **A list is matched by its fewest changes, up to 500.** The table of every pair took 0.9 s for 3,000 names and gave up at 5,000, where it listed 4,951 items for 100 gone.
- **2026-12-22. Kim took the recommended answer to all four questions of this plan** (in chat: "go with all your recommendations").
  - **Originals stay until the person empties the folder.** They do not go after 90 days, when the text could be gone just as it is missed, nor once their problems are settled, since a dropped comment never is.
  - **A zip of the project holds them, and says so.** It is the only backup in a browser that cannot link a folder. Whoever gets it can read the old text.
  - **The first save that keeps an original says one line,** with the number of files and the folder, not one line for each file.
  - **Another tool's point identifier is a loss only when something in the file refers to it.** Stemma replaces every one. If all counted, nearly every glyph of a font from a tool that writes them would be kept; for Stemma to keep them itself would change how points are addressed. The choice is one line, `identifierCounts` in `src/store/lostItems.js`.
- **2026-12-22. What the comparison counts, as it was built.** Each of these came from a real font or a made file that the plan's rules got wrong.
  - **Two numbers are compared by their distance,** which must be under 0.0000006. Rounding both gave a false alarm at the edge.
  - **A `.glif`'s format 1 counts only where the file holds what only that number tells how to read:** an anchor as that format has it, and, since the review, a curve after more than two off-curve points. Else every glyph of a UFO 2 would be kept.
  - **No loss:** another order of the axes in a location, a layer's source moved after the masters, and an empty `<axes>` or `<instances>`.
  - **A loss, where nothing would have shown it:** a doctype with declarations, a key that JSON has twice, and a file that is no UTF-8.
- **2026-12-22. An added entry in a list is no loss, and what is gone is named by itself.** By index, one glyph missing from an order of 3,000 made all that follow it look lost.
- **2026-12-22. A loss is what the files on disk have and a save of the unedited font would not write.** Against the edited font, an edit would count as a loss. Each file is compared when a save of the open first replaces it: the first save alone would miss `proof/builds.json`.
- **2026-12-22. Content is compared by item, not by bytes.** What Stemma adds does not count, nor a difference below the sixth decimal.
- **2026-12-22. `originals/` ignores itself with a `.gitignore` of its own.** `docs/design/triage.md` had planned a line in the project's file, as for `vocab/`. That would change every older project.
- **2026-12-22. A save that loses nothing writes no record.** Otherwise every session of a font whose masters differ would add one.
- **2026-12-22. Kept files go in the save's own batch, and first where there is no journal.**
- **2026-12-22. A place with an old text keeps its settle from record to record; one without is settled only in the record that lists it.** Otherwise a settle could hide a later, different fault under the same id. The file's SHA-256 with the settle would go stale at every edit of that file.
- **2026-12-22. An emptying leaves the ids of its records in `emptied.json`.** Without it, the app's sync would undo one made in the binary.
- **2026-12-22. A sync never removes a record or a kept file because the store has none; only the list removes.** A sync that went one way could take out a file that a record made by the binary still names.
