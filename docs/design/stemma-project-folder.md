# The .stemma project folder

> Exported from the live design doc: https://claude.ai/artifact/Bm7v8ruX6dDvjnJbAg417f

2026-12-11 · Kim Granlund

## Summary

A Stemma project is one folder, `Family.stemma/`. It holds a designspace and its UFO masters, plus everything Stemma knows about the work: settings, treatment defaults, agent history, checkpoints, proposals and the eval set. One short rule decides where each piece of data goes.

- **If it describes the glyph, it lives in the UFO.** Anatomy tags, the live treatment stack and a stable glyph id go in the glyph lib under `com.stemma.*` keys. That way they travel with the glyph through renames and through other UFO tools.
- **If it describes the work, it lives in .stemma.** Settings, defaults, history, checkpoints, proposals, evals and caches sit beside the sources as plain JSON and JSONL.

Any UFO tool (fontmake, RoboFont, FontLab, or Glyphs via glyphsLib) can open `sources/` directly and lose nothing that matters to the font. `.glyphs` stays import and export only. In the browser, the same tree lives in the Origin Private File System. Where the browser allows it, a linked folder on disk mirrors it; everywhere else, a `.stemma.zip` does.

## Principles

1. **UFO stays clean and complete.** The masters must build with fontmake and open in other UFO editors with no Stemma installed. Stemma adds only `com.stemma.*` lib keys and point `identifier` attributes, and UFO 3 tools preserve both.
2. **One folder of plain, diff-friendly text.** State is JSON and append-only logs are JSONL. Data kept per glyph gets one file per glyph. A project can live in git, and changes two people make to different glyphs never touch the same file.
3. **Stable ids, not names.** Glyph names change. Every glyph gets a `com.stemma.glyphId`, and every node keeps its Bezier-spec stable id as its UFO point identifier. History, proposals and tags point at ids, so a rename breaks nothing.
4. **Derived data is disposable.** Baked ink outlines, thumbnails and inference results live in `cache/`. Deleting it costs only time, and it is never committed.
5. **The same tree everywhere.** OPFS, a linked disk folder, a zip and a git checkout hold byte-identical trees. There is no browser-only database format to convert.
6. **Settings are per font; overrides are per request.** Defaults live in `settings/`. A request's overrides are recorded in its history entry and are never written back to the defaults.

## Folder layout

```
Atlas.stemma/
├── stemma.json                 manifest: format version, project id, where the sources are
├── sources/                    pure UFO world, buildable on its own
│   ├── Atlas.designspace       always present, even with one master
│   ├── Atlas-Light.ufo/
│   └── Atlas-Black.ufo/
├── settings/
│   ├── font.json               editing settings: rounding, sharp corner angle, masters mode
│   ├── agent.json              autonomy, review threshold, auto-accept list
│   └── treatments.json         per-font treatment defaults
├── recipes/                    saved treatment + params + selector, re-runnable
├── history/
│   ├── index.jsonl             one line per request: id, time, why, glyphs touched
│   ├── sessions/*.jsonl        full log of one agent session
│   └── checkpoints/*.json      checkpoint: glyph list, base revisions, object refs
├── proposals/*.json            open propose-then-accept changes
├── objects/                    content-addressed .glif snapshots for checkpoints
├── vocab/unknown.json          words the vocabulary did not know, with their requests
├── eval/cases/, eval/runs/
├── cache/                      disposable, never committed
└── .gitignore                  written by Stemma: cache/
```

| Folder | Owner | Committed to git | Safe to delete |
|---|---|---|---|
| `sources/` | the font | yes | no |
| `settings/`, `recipes/` | the designer | yes | resets to defaults |
| `history/`, `objects/` | the agent | yes, by default | loses undo past this session, and the audit trail |
| `proposals/` | the agent | yes | drops open proposals |
| `vocab/` | the designer and the agent | yes | forgets words waiting for review |
| `eval/` | the team | yes | loses the eval set |
| `cache/` | Stemma | no | yes |

Existing UFO repositories can be opened in linked mode. There, `stemma.json` points `sources` at a relative path outside the folder (for example `../sources/Atlas.designspace`), and everything else stays the same.

## Manifest: stemma.json

```json
{
  "format": "stemma-project",
  "formatVersion": "1.0",
  "id": "01JF6ZQ8V3K9T2M4N7P5R1S0AB",
  "name": "Atlas",
  "created": "2026-12-11T16:34:00Z",
  "createdWith": "Stemma 0.1.0",
  "sources": { "designspace": "sources/Atlas.designspace" },
  "locale": "en",
  "history": { "commit": true, "keepSessionsDays": 90 }
}
```

- `id` is a ULID. It names the project's OPFS directory and ties a linked disk folder back to it.
- `formatVersion` is major.minor. A project with a newer minor version opens with its unknown keys preserved. A project with a newer major version opens read-only, with a notice.
- `sources.designspace` is a path relative to the manifest. Linked mode is just a path that starts with `../`.
- `locale` is `en` for now.

## What Stemma stores beyond UFO

| Data | Where | Format |
|---|---|---|
| Editing settings | `settings/font.json` | JSON |
| Agent settings | `settings/agent.json` | JSON |
| Treatment defaults | `settings/treatments.json` | JSON |
| Saved recipes | `recipes/*.json` | JSON |
| Agent history | `history/index.jsonl`, `history/sessions/*.jsonl` | JSONL, append-only |
| Checkpoints | `history/checkpoints/*.json` + `objects/` | JSON + .glif |
| Open proposals | `proposals/*.json` | JSON |
| Unknown-word queue | `vocab/unknown.json` | JSON, sorted by term |
| Eval set and runs | `eval/cases/*.json`, `eval/runs/*.json` | JSON |
| Glyph id, anatomy tags | glyph lib `com.stemma.glyphId`, `com.stemma.anatomy`, default master | plist in .glif |
| Live treatments | glyph lib `com.stemma.treatments`, every master | plist in .glif |

`settings/font.json` holds `rounding`, `sharpCornerTurn` (85) and `moveInAllMasters` (off). `settings/agent.json` holds `autonomy`, `reviewThreshold.glyphs` (20), `autoAccept` and `alwaysPropose` (`removeOverlap`, `export`). In the model, the two files are read as `font.settings = { font, agent }`, and the treatment defaults as `font.settings.font.treatments`.

A history index line looks like this:

```json
{"id":"01JF…","t":"2026-12-11T16:40:02Z","session":"01JF…","why":"Add soft ink traps to the lowercase","glyphs":42,"glyphIds":["01JF…"],"masters":["Light","Black"],"outcome":"accepted"}
```

## How .stemma links to the UFO files

- **Glyph id.** A ULID in the glyph lib, written on first open.
- **Path and node ids.** The Bezier spec's stable ids (`p1`, `n7`, `h5`) are stored as UFO 3 `identifier` attributes on `<contour>` and `<point>`, handles included. Each layer's next-id counter is recomputed on load as the highest id number. A UFO imported without identifiers gets them on first open, assigned in point order so that compatible masters match. Identifiers from other tools that do not follow the `n`/`h`/`p` pattern are replaced.
- **Master id.** The designspace source name. In each UFO's lib, `com.stemma.masterId` keeps Stemma's internal id stable.
- **Live treatments.** As built (PR 5), each layer carries its own stack, `layer.treatments = [{ id, type, target, params }]`, so the stack is written to every master's .glif under `com.stemma.treatments`. This replaces the draft's single stack in the default master with `perMaster` overrides.
- **Node types UFO cannot say.** Tangent and G2 nodes are written as `smooth="yes"`, with the exact type in `com.stemma.nodeTypes`.
- **What Stemma does not model yet** is kept and written back unchanged: components, anchors, guidelines, images, notes, background layers, quadratic curves, axis maps, instances, other children of designspace `<source>` elements, and unknown lib and fontinfo keys.

## Browser storage

```
OPFS root/
├── projects/<project id>/Atlas.stemma/   byte-identical to the tree above
└── trash/                                deleted or replaced projects
```

- **Who writes.** One store worker owns the files. The page and the agent send it requests, and it runs them one at a time. It writes with `createSyncAccessHandle()`, which exists only in dedicated workers and only for OPFS files.
- **Safe writes.** Each changed file is written as `name.stemma-tmp` and then renamed. `cache/journal.jsonl` records the batch, and a second line marks it once every temp file has been written. On the next open, an interrupted save is finished if that line is there and rolled back if it is not.
- **Durability.** On the first save, Stemma calls `navigator.storage.persist()`. If the browser refuses, it says so, because unpersisted OPFS data can be evicted under storage pressure.

| Browser | Open from disk | Save to disk | Offline |
|---|---|---|---|
| Chrome, Edge | `showDirectoryPicker()` links a `.stemma` folder; saves sync back to it | live, to the linked folder | yes |
| Firefox, Safari | pick a folder (`webkitdirectory`) or a `.stemma.zip`; this imports a copy | download `.stemma.zip` | yes |

Sync to a linked folder writes only the files that changed. It keeps a hash per file from the last sync, or from the moment the folder was opened, in `cache/linked.json`. A file that changed on disk since then is not overwritten; it is listed as a conflict. The zip is the same tree without `cache/`.

## .glyphs import and export

Importing a `.glyphs` or `.glyphspackage` file creates a new `.stemma` project, and exporting writes a new `.glyphs` file. Both follow glyphsLib's UFO mapping and its `com.schriftgestaltung.*` lib keys. This is not built yet.

## Versioning and integrity

- **Minor versions add.** Older Stemma versions keep unknown keys and files untouched when they save.
- **Major versions migrate.** The project is copied to `trash/` first, then migrated, and then `formatVersion` is bumped.
- **Open runs a check.** It checks that the designspace and every UFO it names exist, that every glyph has a glyph id, and that node ids match across compatible masters. It also finishes or rolls back any unfinished journal. Problems appear in one list, with a fix for each.

## Decisions

Kim Granlund decided these on 11 December 2026.

- **UFO is the native format.** `.glyphs` is import and export only.
- **Sources live inside the project**, under `sources/`. Linked mode covers existing UFO repositories.
- **Agent history is committed to git.** The index is kept for good, and session detail for 90 days.
- **Review is triggered by glyph count only**, starting at 20 glyphs.
- **A designspace is always written**, even for one master.
- **Both the folder and a single-file `.stemma.zip` are offered.** The zip is the share format and the save format for Safari and Firefox.
- **Export and overlap removal always propose first.** Delete and decompose apply directly, with undo.
- **The unknown-word queue lives in `vocab/unknown.json` (11 December 2026, proposed in the agent evals PR).** It is state about the work, so it is JSON, not a log: one entry per word with its count, first and last time seen, up to five requests it came from, the tools that met it, and `open` or `resolved`. A save merges it with the file on disk, so another tab's words and counts survive. A word the vocabulary has since learned is marked `resolved` on open. The requests are the designer's own words and are committed with the project; this is a minor-version addition, so the format stays 1.0 and older Stemma versions leave the file alone.

## Built so far (PR 4)

Built so far: UFO 3 and designspace reading and writing, the manifest, settings, history with 90-day pruning, journaled saves, the zip, the OPFS store worker, linked-folder sync, and Save and Open in the page.

Not built yet: checkpoints and `objects/`, proposals, recipes, the project eval set, `$schema` files, the full open check, `.glyphs`, and remembering a linked folder across page reloads.

Added in the agent evals PR: `vocab/unknown.json`, written by Save and read by Open (`src/vocab/queue.js`, `saveProject(fs, font, { unknownWords, unknownWordsBase })`).

## Sources

All checked on 11 December 2026.

- [Glyph Interchange Format (GLIF), UFO 3](https://unifiedfontobject.org/versions/ufo3/glyphs/glif/): identifiers must be unique among all identifiers in a glyph. `smooth` may be set on every point type except `offcurve`. `move` must be the first point of a contour. `qcurve` uses TrueType implied on-curve points. `lib` holds one dictionary with reverse-domain keys.
- [UFO 3 conventions](https://unifiedfontobject.org/versions/ufo3/conventions/): the user-name-to-file-name algorithm (illegal characters, `_` after capitals, a leading `_` for reserved names, the 255-character limit, and a 15-digit counter on clashes). Stemma follows fontTools' list of illegal characters, so its names match the files fontTools writes.
- [UFO 3 specification](https://unifiedfontobject.org/versions/ufo3/): `metainfo.plist`, `fontinfo.plist`, `lib.plist`, `layercontents.plist` and `glyphs/contents.plist`.
- [designspaceLib document XML structure](https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html), fontTools: axis `minimum`, `maximum` and `default` are user-space values, and `<dimension xvalue>` is a design-space value. `<map input output>` maps user space to design space. A source's `<lib>`, `<info>` and `<features>` are deprecated in 5.0 but still read, so Stemma keeps them.
- [createSyncAccessHandle()](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createSyncAccessHandle), MDN: it works only inside dedicated Web Workers, and only for files in the origin private file system.
- [Origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system), MDN: OPFS is private to the origin, invisible to the user, and subject to storage quotas. Clearing site data deletes it.
- [FileSystemHandle.move()](https://caniuse.com/mdn-api_filesystemhandle_move), caniuse: full support in Firefox 111+ and Safari 15.2+, and partial support in Chrome and Edge 102+. Stemma removes the target first and falls back to copying, so a rename works either way.
- [File System Access](https://web-platform-dx.github.io/web-features-explorer/features/file-system-access), web-features: supported in Chrome and Edge 86+. Firefox's standards position is negative, and Safari opposes it on security grounds, so linked folders are a Chromium extra.
- [Directory selection from file input](https://caniuse.com/input-file-directory), caniuse: `webkitdirectory` works in Chrome, Edge, Firefox and Safari on desktop.
- Checked by running: fontTools 4 reads the saved UFOs with validation on, `fontmake -m StemmaTest.designspace -o variable` builds the sample, and a UFO written by fontTools (`test/fixtures/external`) round-trips with no changes except the point a test moves.
