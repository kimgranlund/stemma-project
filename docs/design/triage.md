# Triage: what opening a font found, kept and mended

Status: spec.
Purpose: List what opening a font found, also after a save, keep the text a save would replace, and give a model the steps that mend it.

Asked for by Kim on 22 December 2026 (#872): a general set of command line triage functions, and a function that lets a model fix a problem without destroying the source file.

## In short

- **Keep.** A save that would lose something first keeps the original text inside `.stemma`, with a record of the problems.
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

The deleted file is a fault of its own and is mended first, apart from this plan.

## What triage lists

Three sources, joined by problem id:

- **This open's report:** exact, but gone in the next session.
- **The kept records:** what earlier opens found and a save then wrote over.
- **A read of the files without a session,** `stemma triage PATH`, for a font that will not open. It names every file that cannot be read, not only the first.

`triage` is a command of its own. `check` judges the drawing as it is now, and CI fails on its warnings under `--strict`; old reading problems there would fail builds for another reason. `help` and `man` print documentation, and `find` returns parts of glyphs. From `landmarks` it takes the way of offering a `repair` step.

## How a problem is named

Each reader also gives `kind`, `file`, `master` and `places`, each place with the project's own address (`n/Light/p1/n2`), the key, the text that was there and the value used. The id is `x` and eight hex digits, from the kind, the file inside the project and the key in it. It is the same on every read, and mending one problem does not rename another. A place in a list is not used, nor a glyph id made at the open, which is not stable until it is saved.

## Keeping the original

| Source | When the original is lost | What is left of it today |
|---|---|---|
| `.stemma` in the browser | The first save | Nothing |
| A linked folder, or the binary's folder | The save that writes the folder | Git's copy, if it was committed |
| A UFO or designspace brought in | The copy is changed during the import | The person's own file, untouched |
| A Glyphs file or a compiled font | Parts are not read | The person's own file, untouched |

- **Where:** the bytes in `objects/`, named by their SHA-256, and one record for each open under `history/`. A copy beside the file would show up in other UFO tools; a checkpoint holds the font as read, so it cannot hold the text; `cache/` never reaches a linked folder.
- **When:** on every save that loses something, not only in a repair. By the time anyone repairs, a save, a checkpoint, an export or an MCP client may have written over the text.
- **Order:** the kept text is in the same journaled batch as the save. In a linked folder it is written before the sources, and a test holds that.
- **Size:** only a file with a loss is kept, each distinct text once.
- **Git and privacy:** it is the font's own text. `history/` and `objects/` are committed unless `history.commit` is false.
- **Glyphs and compiled fonts:** the record holds the file's name, its SHA-256 and what was not read. The file is not copied: it can be large, and a licensed font could end up in a public repository.

## What a repair is

Existing operations through `edit`. A new operation would change the `edit` tool's list of operations, and so what the model sees. The text of a source file is edited only for a font that will not open; Stemma's part there is to name the file.

| Problem | Step | Who decides |
|---|---|---|
| Coordinate, width, scale, anchor, code point, kerning | `moveNodes`, `setWidth`, `setComponentTransform`, `moveAnchor`, `setUnicodes`, `setKerningPair` | The model when the old text or a checkpoint shows the value (`1OO` is 100), otherwise the designer |
| Font info or a lib entry | An operation where there is one, otherwise the file | The designer |
| A glyph's file is missing | Before a save, put it back and open again. After one, `restoreGlyphs` from a checkpoint or the kept file | The model when there is a source, otherwise it is drawn again |
| A repeated glyph id | Mended on reading; a link may mean the wrong glyph | The designer |
| Point ids that differ between masters | `renamePoints`, which always proposes | The designer |
| Other counts of points or paths | Drawn again | The designer |
| Settings that are not JSON | The file. Defaults could loosen the review threshold | The designer |
| Parts of a Glyphs or compiled font that are not read | None. Keep the source | Nobody |

The agent edits or proposes as the settled decision says, and an MCP client always proposes. Undo gives back the font as read, never the bad text, which stays in the record. Tried in memory: `moveNodes` set the point in one master and left the other alone, `restoreGlyphs` put a glyph back from its original `.glif`, and undo took each back.

## Doors

| Door | List | Mend | What the chat's model sees |
|---|---|---|---|
| Shell and the app's command box | the `triage` command | `edit` | unchanged |
| CI | `triage --strict` | refused, as now | unchanged |
| MCP | a read-only extra tool, as `picture` is | `edit`, as a proposal | unchanged |
| The chat's model and WebMCP | a `triage` tool | `edit` | changes, so it needs a recorded paid run |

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

1. **Keep what a save would lose** (Deep: a format). The problem's fields and id, the record and the kept bytes. The save's notice says where the original is. Tests: the kept bytes are identical for each kind, also through a checkpoint, an export and an MCP save; a second save adds nothing; a linked folder has the kept text first; an interrupted save.
2. **`triage` and `triage <id>`** (Standard). Tests: the list before and after a save, and ids equal across two opens. Evals: open a broken font, run the offered step, then check the point's position, the other master and undo.
3. **`stemma triage PATH`** for a font that will not open (Standard). Tests: every bad file is named, and the folder is unchanged byte for byte.
4. **The MCP tool** (Standard). Tests: list, propose, save, open again; the model view's hashes are unchanged.
5. **The chat's tool** (Standard, with a recorded paid run that Kim agrees to first).

## Open for Kim

Asked on 22 December 2026, each with the recommended answer the plan above follows.

1. **Where the original lives:** in `history/` and `objects/`, committed to git by default (recommended), or in a local folder that git ignores.
2. **When a save keeps it:** whenever opening changed or left something out (recommended), only when a repair runs, or for every file a save rewrites.
3. **When nothing shows the right value:** ask the designer (recommended), always propose, or guess and say so.
4. **The chat's own tool:** after the shell and MCP versions work (recommended), now, or not at all.

## Decisions

- **2026-12-22. Stemma gets triage commands, and a way for a model to fix a problem without destroying the source file (Kim, #872).** How is open: see "Open for Kim".
