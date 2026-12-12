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
├── proof/samples.json          saved proof samples: text, size, direction, language, features, active occurrence
├── proof/builds.json           a receipt per built font: file name, SHA-256 of its bytes, revision, target
├── objects/                    content-addressed .glif snapshots for checkpoints
├── vocab/unknown.json          words the vocabulary did not know, with their requests
├── skills/*.md                 the project's own chat skills; replace built-ins of the same name; the chat proposes, the designer saves
├── attachments/<sha256>.<ext>  images sent in the chat or traced over, named by the hash of their bytes (chat-images.md)
├── eval/cases/, eval/runs/
├── cache/                      disposable, never committed
└── .gitignore                  written by Stemma: cache/ and vocab/
```

| Folder | Owner | Committed to git | Safe to delete |
|---|---|---|---|
| `sources/` | the font | yes | no |
| `settings/`, `recipes/` | the designer | yes | resets to defaults |
| `history/`, `objects/` | the agent | yes, by default | loses undo past this session, and the audit trail |
| `proposals/` | the agent | yes | drops open proposals |
| `proof/` | the designer (samples) and Stemma (build receipts) | yes | forgets saved samples, and which builds Stemma made |
| `vocab/` | the designer and the agent | yes | forgets words waiting for review |
| `skills/` | the designer (the agent proposes, the designer saves) | yes | falls back to the built-in skills |
| `attachments/` | the designer (images sent in the chat) | yes | the chat's images are gone from the project, and a layer that traces over one (`com.stemma.backgroundImage` in its glif lib) shows a dashed square in its place |
| `eval/` | the team | yes | loses the eval set |
| `cache/` | Stemma | no | yes |

Existing UFO repositories can be opened in linked mode. There, `stemma.json` points `sources` at a relative path outside the folder (for example `../sources/Atlas.designspace`), and everything else stays the same.

## Manifest: stemma.json

```json
{
  "format": "stemma-project",
  "formatVersion": "2.0",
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
| Treatment defaults | `settings/treatments.json`, keyed by treatment id (`treatment:ink-trap`) | JSON |
| Saved recipes | `recipes/*.json` | JSON |
| Agent history | `history/index.jsonl`, `history/sessions/*.jsonl` | JSONL, append-only |
| Checkpoints | `history/checkpoints/*.json` + `objects/` | JSON + .glif |
| Open proposals | `proposals/*.json` | JSON |
| Unknown-word queue | `vocab/unknown.json` | JSON, sorted by term |
| Eval set and runs | `eval/cases/*.json`, `eval/runs/*.json` | JSON |
| Glyph id, anatomy tags | glyph lib `com.stemma.glyphId`, `com.stemma.anatomy` (each ending's `part` as an id, `anatomy:serif-part`), default master | plist in .glif |
| Live treatments | glyph lib `com.stemma.treatments` (each `type` as an id, `treatment:ink-trap`), every master | plist in .glif |
| Kerning groups and pairs | each UFO's `groups.plist` and `kerning.plist`, read into `master.groups` and `master.kerning` and written back on save | plist |
| Spacing links | glyph lib `com.stemma.metricsKeys` (default master, shared), `com.stemma.masterMetricsKeys` (each master's own) | plist in .glif |
| Smart components | glyph lib `com.stemma.glyphAxes` (default master), `com.stemma.glyphLocation`, `com.stemma.componentValues`; smart layers in UFO layers `com.stemma.smart.N` | plist in .glif |
| Contextual alternates (calt) | glyph lib `com.stemma.alternates` of each default glyph, default master: `{ calt: { glyph: <alternate's glyph id>, mode } }` | plist in .glif |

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
- **What Stemma does not model yet** is kept and written back unchanged: guidelines, images, notes, background layers, quadratic curves, axis maps, instances, other children of designspace `<source>` elements, and unknown lib and fontinfo keys.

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

## Checkpoints and saved proposals

A checkpoint is one JSON file plus the layer snapshots it points at:

```json
{"id":"01JF…","name":"before serifs","t":"2026-12-11T21:40:00Z","why":"…",
 "version":2,"scope":["glyphs","project"],
 "masters":["m-light","m-bold"],"defaultMaster":"m-light","order":["n","o","v"],
 "glyphs":{"01JF…":{"name":"n","masters":{"m-light":"3fa2…","m-bold":"9c01…"}}},
 "project":"77b0…"}
```

- **Objects.** `objects/3f/a2….glif` is the layer's `.glif` exactly as the UFO holds it (the default master's carries the glyph-level lib keys), named by the SHA-256 of its bytes. A layer that did not change is stored once. Objects are only added; cleaning up unused ones comes later.
- **One journaled write.** `checkpoint` saves the project, and the checkpoint file and its new objects go in the same journaled batch as the save.
- **Project fields (version 2, issue #60).** `project` names `objects/77/b0….json`, the project fields as JSON: every master with its name, location, metrics, zones, kerning and groups, the family name, the default master, the designspace and the derived italics (`derivedStyles`), with `null` for a field that was absent. It is content-addressed like the layers.
- **Restore** matches glyphs by glyph id, so a glyph renamed since takes back its old name, a glyph made since is deleted and one deleted since comes back, in the checkpoint's order. It runs as one edit, the L0 operations whose arguments carry the data: `restoreProject` first when the project fields differ (so every master has a layer slot), then `restoreGlyphs`. So it replays, undoes as one step, and becomes a proposal over the review threshold like any edit. A restore is exact: rounding on commit does not apply. An automatic "Before restore …" checkpoint is taken first. When the master set differs, every glyph is restored whole, and a master added since the checkpoint is deleted with its layers (and reported).
- **Glyph-only checkpoints.** A checkpoint with no `version` was made before Stemma kept the project fields. `checkpoints` lists its scope as "glyphs only"; restoring it puts the glyphs back, keeps the family name, metrics, kerning, designspace and derived italics as they are and says so, keeps the layers of a master added since, and is refused (`master-set-changed`) when a master it holds was deleted since.
- **Proposals.** An open proposal is saved as `proposals/<ulid>.json`: its normalised steps, master, why, the glyphs it touches by name and glyph id, and a hash of each of those glyphs when it was proposed. A proposal that changes project fields is version 2 and also holds `fields` (the leaf keys it writes, such as `familyName` and `masters/m-bold/metrics/xHeight`) and `reads`, a hash of each leaf's value when it was proposed (`fieldHash`: `cyrb53-canonical-json`). On open each one is rebuilt by running its steps again, and reports when its glyph or a field it writes changed since (`changedSince: ["(familyName)"]`); a proposal whose field changed is refused on accept. One that no longer applies is reported and its file left on disk. A save removes only the files of proposals this session accepted or rejected. Export proposals are never saved.

## .glyphs import and export

Import reads Glyphs 3 and Glyphs 2 `.glyphs` files and `.glyphspackage` folders. It converts them into a designspace and one UFO per master on glyphsLib's mapping, then opens them through the same path as a UFO folder, as a new project. Export writes a Glyphs 3 file, or the same data as a Glyphs 3 package folder in a zip, from the saved project.

There is one mapping, from Glyphs 3 data to UFO (`src/store/glyphsApp/toUFO.js`). The other readers reshape into it:

- **Glyphs 2** (`glyphs2.js`): a file with no `.formatVersion`. Copyright, designer, manufacturer and their URLs become `properties`; `kerning` becomes `kerningLTR`; feature `name` becomes `tag`. Masters take their axis values from `weightValue`, `widthValue`, `customValue` and `customValue1` to `3` in order, on the axes the font's `Axes` custom parameter names. With no `Axes` parameter, glyphsLib's defaults are used: Weight (`wght`, 100), Width (`wdth`, 100) and Custom (`XXXX`, 0). An axis is kept when the masters differ on it or sit off its default, and Weight is kept when nothing else is. A master's name is its `Master Name` custom parameter, then `name`, then width, weight and custom name with "Regular" dropped, and "Italic" added when it has an italic angle. Metrics come from `ascender`, `capHeight`, `xHeight` and `descender`. Glyphs take `unicode` as comma-separated hex, and `leftKerningGroup` / `rightKerningGroup` as Glyphs 3's `kernLeft` / `kernRight`. Layers take `paths` and then `components`, node strings (`"x y CURVE SMOOTH {userData}"`), anchor `position` strings, the full component `transform` matrix (so skew comes through), and `userData.PartSelection`.
- **`.glyphspackage`** (`package.js`): `fontinfo.plist` is the font without glyphs. Each `glyphs/*.glyph` file is a glyph, in `order.plist` order, then any others by name. `UIState.plist` holds the display strings. `order.plist` and `UIState.plist` may be missing. The package is found by its `fontinfo.plist` beside a `glyphs` folder of `.glyph` files, whether the person picked the package folder itself, the folder holding it, or a zip of it. Two packages in one pick are refused. On macOS, Finder shows a package as one file, so a zip of it, or a folder picker that can enter packages, is the dependable route.
- **The default master** follows glyphsLib's `get_regular_master` for both versions: the `Variable Font Origin` custom parameter (a master id), then the older `Variation Font Origin` (a master name), then the master named by the style all masters share ("Regular" when they share none), then the first master. Export writes `Variable Font Origin`, so the default survives a round trip.

| Glyphs | UFO and Stemma |
|---|---|
| `fontMaster`, `axesValues` | one UFO per master, its designspace location; the master id is kept in `com.stemma.masterId` |
| `metrics` + `metricValues` | ascender, capHeight, xHeight, descender: the first metric of each type, as glyphsLib takes it |
| `glyphname`, `unicode` (decimal), `category`, `subCategory`, `export = 0` | glyph name, unicodes, `com.stemma.category` and `subCategory`, `public.skipExportGlyphs` |
| master layer `width`, `shapes`, `anchors` | advance, contours, components (`ref`, `pos`, `scale`, `angle`; Glyphs 2 `transform`), anchors |
| node `(x,y,l\|c\|q\|o[s])`; closed path start node last | point types and `smooth`; the start node moves to the front. A smooth node with a line on one side is a tangent node; G2 goes in the node's user data |
| `kernRight` / `kernLeft` | `public.kern1.<group>` / `public.kern2.<group>` |
| `kerningLTR` per master | each UFO's `kerning.plist`; `@MMK_L_` to `public.kern1.`, `@MMK_R_` to `public.kern2.` |
| `classes`, `featurePrefixes`, `features` | `features.fea`; export writes it back as one prefix |

Not imported, and listed in the open report: brace, bracket and colour layers, backgrounds, hints, guides, annotations, instances, custom parameters, right-to-left and vertical kerning, user data. Smart components stay live: glyph axes, smart layers and placement values are imported and exported (see `smart-components.md`). Export writes live treatments drawn into the outline and leaves behind Stemma's own lib data, background layers, guidelines and images; the export summary says so. A package export is a zip holding `Name.glyphspackage/` with `fontinfo.plist`, `order.plist` and one `glyphs/<name>.glyph` per glyph, named as UFO names glyph files (`A_.glyph`).

Checked by running, against glyphsLib 6.17.2's `to_designspace(minimal=True, propagate_anchors=False)` on four of its own test files (GlyphsUnitTestSans3 and GlyphsUnitTestSans, Glyphs 3 and 2; the GlyphsUnitTestSans3 and Playfair-dollar packages). For each one, Stemma's import gives the same default master, master locations, metrics, glyph order, export flags, kerning, groups, outlines, components and anchors, coordinates within 10⁻⁶. The only glyphs left out are the ones glyphsLib makes from bracket layers; glyphs that use smart components are compared as drawn, against glyphsLib's drawn-out outlines. Exporting GlyphsUnitTestSans3 again and reading it with glyphsLib gives the same outlines, components and widths in every master, for every glyph that does not use smart components. The tests also count components through both round trips, since an earlier export wrote none. A package exported from the Glyphs 2 file opens again with the same outlines, masters, glyph order and kerning, and glyphsLib reads it as 12 glyphs in three masters with Regular as the default. The sample font's `.glyphs` export opens in glyphsLib with the same outlines as its UFO export, except the ink-trapped v, whose traps are drawn in.

## Font binaries: OTF and TTF

`export otf` and `export ttf` build one static font per master and per designspace instance from the saved project, and zip them when there is more than one (`Family-otf.zip`). `--only Bold` builds one font, unzipped; `--masters` leaves the instances out; `--keep-overlaps` skips overlap removal. An instance whose blend leaves a closed contour with no area, although every source contour has area (the masters start it at different points, so opposite corners meet), is not built, and the error names the glyph and contour; one that keeps less than three quarters of the area its sources predict builds with a note to check the start points. `export variable` runs the same check at every named instance and at the midpoint of each pair of masters, a finite sample, and refuses when a contour collapses there. `--only` takes a target id (`m-bold`, `instance:Bold`) or a style name; a style name that two targets share is refused with both ids, and two fonts whose file names match once case is folded are refused before anything is written, so one never overwrites the other in the zip. Like every export, the agent's request is a proposal that the person accepts, and the options travel with the proposal. Accepting it is refused when the outlines, masters, instances or font info changed since it was proposed (reject it and export again), and a proposal whose write fails stays open for a retry. The build runs in the store worker, in `src/export/`:

| Step | What happens | Matches |
|---|---|---|
| Layers | Live treatments are drawn in, as the canvas shows them, then smart component placements are drawn out at their values (`drawOutSmart`), in each master before an instance is interpolated | the `.glyphs` and UFO exports |
| Instances | Each `<instance>` location is read in design coordinates (`xvalue`, or `uservalue` through the axis `<map>`), and each glyph is interpolated with fontTools' VariationModel, ported once in `src/core/variation.js` (`designModel`), the same port that draws smart components. Widths, component transforms, vertical metrics, the numeric font info and kerning interpolate too | fontmake's instancer |
| Components | CFF decomposes every component. TrueType keeps a glyph made only of components as a composite, unless a component mirrors, uses a glyph left out of the export, or does not fit the 2.14 scale; a glyph that mixes paths and components is decomposed | ufo2ft |
| Quadratic sources | A UFO `qcurve` segment is read as a TrueType spline with implied on-curve points, so quadratic UFOs export at their true shape | the UFO spec |
| Overlaps | Merged with the path-boolean backend (`pathOps.union`), then outer contours run counter-clockwise and counters clockwise | fontmake's default for static fonts |
| TrueType curves | cu2qu, ported from fontTools, within 0.001 em; contours reversed to clockwise-outer | fontmake's defaults |
| Tables | `head`, `hhea`, `maxp`, `OS/2` 4, `hmtx`, `cmap` 4 and 12, `name`, `post` (3.0 for CFF, 2.0 with names for TrueType), `glyf` and `loca`, and a `GPOS` `kern` lookup are written by `tables.js` with ufo2ft's fallbacks for every font-info key the UFO leaves out. The `CFF ` table comes from opentype.js | ufo2ft 3.11.0 |
| Marks | A glyph with an incoming anchor (`_top`, `_bottom` ...) is a mark. For each such name X, one MarkBasePos lookup (feature `mark`) puts marks with `_X` on non-mark glyphs with X, and one MarkMarkPos lookup (`mkmk`) puts them on marks with X, so stacks build up. In a static font every anchor is format 1. Each `mkmk` lookup has a mark filtering set (its marks and their base marks), as ufo2ft writes it. GDEF gives glyph classes only to glyphs in a lookup: base 1, mark 3, a mark that carries marks 3; a glyph in no lookup has no class, as in fontmake. Instances interpolate anchors by name. Ligature (`top_1`), caret and cursive anchors are left out with a note, as is a mark with nothing to attach to. When `features.fea` defines `mark` or `mkmk`, the anchors' lookups are left out unless the block holds a `# Automatic Code` line (see Features). In the variable font an anchor that moves between masters is format 3 (below) | ufo2ft's mark feature writer, by behaviour; checked with HarfBuzz |
| Kerning | `kerning.plist` and `groups.plist` of each master, flattened to glyph pairs by the UFO lookup order (glyph-glyph, glyph-group, group-glyph, group-group), as PairPos format 1, split into 64 KB subtables, through Extension lookups when the lookup passes 64 KB. The lookup ignores marks; pairs with a mark on either side go in a second lookup without that flag, as ufo2ft splits them | the UFO spec; ufo2ft 3.11.0 kern feature writer |
| Weight class | The font info's `openTypeOS2WeightClass` for a master. Otherwise a `wght` axis with a `<map>` gives the user-space value; an unmapped axis whose values all fall from 100 to 1000, with the default master from 300 to 500, gives the value itself; any other unmapped axis (Glyphs' stem-like master values, such as 17, 90 and 220) gives the style name's class: Thin 100, Extra Light 200, Light 300, Regular 400, Medium 500, SemiBold 600, Bold 700, Extra Bold 800, Black 900. The export notes say which rule applied | OpenType `usWeightClass` (1 to 1000, 400 regular) |
| Contextual alternates | The rule set with `setAlternates` (`src/core/alternates.js`) as a `GSUB` `calt` feature for DFLT and latn: a ChainContextSubst format 3 lookup (class mode: backtrack and input are every default; repeat mode: one subtable per default, backtrack and input that glyph) that calls a SingleSubst lookup from each default to its alternate. Glyphs are mapped to the final glyph order, so unencoded alternates work. The export of a font fails, naming the rule, when a glyph of the rule is left out, an alternate is gone, or `features.fea` has a `calt` block of its own | the GSUB chapter of OpenType 1.9.1 (read 12 December 2026), checked with HarfBuzz |
| Features | `features.fea` of the master (the default master's for an instance) is compiled in full by `src/export/feaBuild.js`, parsed by `src/formats/fea.js`: `languagesystem`, glyph classes and ranges, named lookups, every GSUB type (single, multiple, alternate, ligature, chained context, reverse chaining), every GPOS type (single, pair with glyphs and classes, cursive, mark to base, ligature and mark, chained context), `lookupflag` with mark attachment classes and filtering sets, `script`, `language` (with `exclude_dflt`, `required`), `subtable`, `useExtension`, `aalt`, `size`, `featureNames` (`ss01` ...), `cvParameters`, `table GDEF` and `table name`, and `include()` (looked for beside the UFO, then inside it). Lookups are grouped, flagged, ordered and registered as feaLib does (a `language` statement inherits only its own block's default lookups), pair rules are split into subtables by value format and overlapping class kerning keeps the first rule that covers a pair, as fontTools does, and lookups past 16-bit offsets become Extension lookups. Stemma's kern, mark, mkmk and calt are merged as ufo2ft's feature writers do in their default skip mode: a feature the file defines is not generated, unless its block has a `# Automatic Code` line, where the generated lookups go as a block of their own (statements after the line start a new block, with script, language and lookupflag reset). With no `languagesystem` in the file the features are registered for DFLT and latn. GDEF classes come from `table GDEF` when the file has one, otherwise from the lookups in the font (the generated mark lookups only when they are placed), as feaLib infers them. A missing glyph, class or include is an error naming the file and line. Not compiled yet, and an error naming the line: variable values, device tables and `conditionset`; `table BASE`, `OS/2`, `head`, `hhea`, `vhea`, `vmtx` and `STAT` blocks are read and left out with a note | the OpenType feature file specification 1.27 (AFDKO, read 12 December 2026), fontTools feaLib 4.69.1 and ufo2ft 3.11.0 `featureWriters`, read and run 12 December 2026; checked with HarfBuzz |
| Left out | `public.skipExportGlyphs` glyphs (from the designspace `<lib>`, else the default master's lib), open paths. A `.notdef` box is added when the font has none, and `.notdef` is always glyph 0 | fontmake |

Not done yet, and said in the export notes: there is no hinting, no WOFF2, and no `<instance location="label">`. Variable fonts are built by `export variable` (next section). Group kerning is flattened to pairs, which is correct but larger than fontmake's class kerning.

**Checked against fontmake.** `test/fixtures/export` is a five-master, two-axis font written by fontTools that has each case above in it: overlaps, a ring, a multi-point TrueType spline, plain, scaled, mirrored and mixed components, a component of a skipped glyph, an empty glyph, a `.notdef` out of place, a code point past the BMP, kerning with groups, exceptions and an explicit zero, an axis map, an intermediate master, and instances in user and design coordinates. `scripts/make-export-fixture.py` builds it with fontmake 3.12.2 and stores what fontmake made in `expected.json`. `test/export.test.js` builds the same 16 fonts in Stemma, reads them back with opentype.js (not Stemma's own reader), and requires the same glyph order, advance widths, side bearings (within 1 unit), bounds (within 1 unit), outline areas (within 0.5%), kerning, cmap, names 1, 2, 4, 6, 16 and 17, OS/2 metrics, `hhea`, `head` and `post` values. Two differences are deliberate: a master with no weight or width class in its font info takes them from its location (fontmake writes 400 and 5 for every master), and `fsType` is ufo2ft's default 4 in every font (fontmake's instances came out 8). `scripts/check-fonts.py` runs OTS, the sanitiser Chrome and Firefox use, and fontTools over exported files: every table decompiles, checksums hold, and side bearings, `maxp`, `hhea` and the OS/2 average width equal fontTools' recalculation. `test/export.test.js` also builds OTF and TTF from GlyphsUnitTestSans3 and checks that the smart h, m and n have glyphsLib's drawn-out outlines (area within 0.5%, bounds within 1 unit) and not the part's master shape. `scripts/export-smoke.cjs` exports from the header menu and through an accepted proposal in Chromium, and loads each font with `FontFace`.

**Features checked against fontmake.** `test/support/features.js` makes three fonts, FeaA, FeaB and FeaC, whose `features.fea` files (`test/fixtures/features/`) use every rule kind above, `# Automatic Code` in `kern` and `mark` (FeaA) and an include, an explicit GDEF, name records, an extension lookup and the font's own `kern` and `mark` (FeaB), and the cases an independent review found by fuzzing Stemma against fontmake: pair rules with mixed value formats, language inheritance across blocks, several tags in one `language` statement, a marker mid-block, a byte order mark and a Mac Roman name (FeaC). `scripts/make-features-fixture.py` builds them with fontmake 3.12.2, shapes 510 cases (texts, feature sets and languages) with uharfbuzz 0.57.0 in fontmake's fonts and in Stemma's (`scripts/build-feature-fonts.mjs`), and writes `expected.json` only when every glyph, cluster and position agrees, and GDEF classes, ligature carets, mark filtering sets, `usMaxContext`, feature names and `size` parameters match too. `test/features.test.js` requires today's tables to be byte for byte the ones shaped, and checks the error messages, the overlapping class kerning, extension lookups and the variable font.

**Contextual alternates checked with HarfBuzz.** `scripts/make-alternates-fixture.py` builds two fonts from `test/support/alternates.js` (class mode over B, C and Ç; repeat mode over B, C, O, K and E; C.ss01 20 units wider; one kerning pair), reads each with fontTools with checksum checking on, and shapes BC, BBB, B.C, B C, CC, BOOKKEEPER, BÇ, ÇÇÇ and B. with uharfbuzz 0.57.0, `calt` and `kern` on and off, into `test/fixtures/alternates/expected.json`. `test/alternates.test.js` requires that today's `GSUB` is byte for byte the table that was shaped, and that the editor's evaluator (`applyCalt`) gives HarfBuzz's glyphs, clusters and advances for every case in OTF and TTF. HarfBuzz runs in Python until Kim decides on a JS shaper for the tests.

### Derived italics

Issue #85. A master or instance can have a **derived italic sibling**: a recipe in `settings/font.json` under `derivedStyles`, keyed by the upright's id, with a slant angle (9 leans right by 9°), a style name (default "Italic" for Regular, else "<style> Italic"; one equal to the upright's, or adding only Regular, Roman, Upright or Normal, is refused), an overlap policy (remove, the default, or keep) and optional style-map style and PostScript name. `derive set Medium --angle 9`, `derive preview Medium --angle 9 --glyph E` (a trial on a private copy; nothing is kept), `derive clear Medium` and `derive` (list). An otf or ttf export then builds the italic beside its upright (`src/export/derive.js`): the upright's layers are resolved onto a private copy, components decomposed, overlaps merged once, and every point and anchor moved by x′ = x + y × tan(angle) with y unchanged; advances stay, and bounds and side bearings are measured from the sheared outline. The masters are never changed. The italic shares the upright's style-map family (Medium Italic links to Medium as its italic; Italic to Regular), sets `fsSelection` ITALIC, `macStyle` italic, `post` and font-info italic angle −9 and the caret slope, and gets its own PostScript name (`Family-MediumItalic`). A recipe whose upright is gone is reported in the export notes and only that italic is skipped.

**Glyph swaps** run first, on the same private copy: `derive set Medium --angle 9 --swap zero=zero.slash` exchanges the two glyphs' drawings (paths, components, advance width and anchors), while Unicode, export eligibility and kerning stay with the names. So U+0030 shows the slashed drawing, and a composite that places `zero` by name follows it. A swapped drawing that itself places a glyph of a swap (a `zero.slash` built from `zero` and a slash) has that placement drawn in from the layers as they were, so it keeps its shape and cannot point at itself. Placements bound live to an anchor or a width (issue #81) are resolved again against the swapped drawings; one that can no longer follow (the new drawing lacks the anchor) blocks the italic. A glyph may be in one pair only. A pair is refused, naming the glyphs, when it names `.notdef`, when a name is missing, left out of the export (`public.skipExportGlyphs`) or a smart part (its placements are already drawn out), or when the swap makes a component cycle; the refusal blocks that italic only, and `derive set` checks the names when the recipe is set. The export notes list the swaps. When the font has no `.notdef`, or leaves its own out of the export, the added box is slanted with the rest.

`derive set` and `derive clear` check the recipe and then run one `setDerivedStyle` edit, so a recipe change is an undo step, reviewed and saved like any edit (issue #60). The agent's `derive` tool spells the same calls, and its set and clear also answer with `restore`, the command that puts the recipe back. **A variable italic.** When the default master has an enabled recipe, `export variable` also builds `Family-Italic-VF.ttf` and hands both fonts over in one zip. Every master is slanted by that one recipe, since one variable font takes one slant: glyph swaps run first, in every master; then components are decomposed and every point and advance-preserving shear applied, with overlaps kept (merging them per master would break point compatibility, and fontmake keeps them in variable fonts too). Recipes on other masters that differ in angle or swaps are named in the notes. The font is flagged italic as the static italic is (`post.italicAngle`, the caret slope, `fsSelection` bit 0, `macStyle` bit 1), its names come from the default master's italic, and its named instances are the upright's with Italic added ("Bold" becomes "Bold Italic", "Regular" becomes "Italic", a name that already says Italic is kept). A recipe with its own style name carries what it adds to the instances and the file name ("Slanted" gives `Family-Slanted-VF.ttf` and "Bold Slanted"). An italic that cannot be built (a swap naming a glyph one master lacks, say) never stops the upright: it is listed as not built. The upright is the last receipt, so a bare `sample compare` checks it. Each file leaves its own receipt; the italic's target is `derived:<default master id>`, so a sample compares against it as against the static italic. Checked with fontTools 4.55 `instancer` at both masters of the sample font: the italic's n (swapped with v) is the upright v slanted by 9° within 0.35 units, with v's advance and n's code point. **The pair.** Both files carry an `ital` axis in `STAT`, after the design axes and not in `fvar`: the upright names ital 0 Roman, a format 3 axis value flagged elidable and linked to ital 1, and the italic names ital 1 by what its recipe adds to the name (Italic, or Slanted). Both elided fallback names say Regular. The upright carries the link only when its italic was built in the same export; an italic that fails leaves an upright whose `STAT` names its axes only. This is the record gftools writes for a Google Fonts family with an italic (`gftools/stat.py`, `gen_stat_tables_from_config`, main branch, checked 12 December 2026), and fontTools 4.55 reads both files' `STAT` back as written.

**The Italic pane** (`src/ui/panels/italic.js`, on the rail) shows one form per master and instance: angle, style name and swaps, with Add italic or Update (`derive set`), Clear (`derive clear`) and Preview (`derive preview`, which now also returns the upright and the slanted glyph as SVGs filled with `currentColor`, shown side by side). `derive list` also returns `uprights`, every master and instance with its recipe, so the pane can offer an italic for one that has none.

## Variable fonts

`export variable` builds one variable TrueType font, `Family-VF.ttf`, from every master of the saved project (`src/export/variable.js`, tables in `src/export/vartables.js`). It takes no `--only`, `--masters` or `--keep-overlaps`, and a font with one master is refused. Like every export, the agent's request is a proposal the person accepts.

| Step | What happens | Matches |
|---|---|---|
| Masters | Each master is resolved as for a static export: live treatments drawn in, smart components drawn out at its values | the static export |
| Compatibility | Every glyph is built the same way in every master: components decomposed in all of them or in none (a composite stays when only its offsets vary), contour directions set from the default master, the same segment types required in each master, then cubics converted with `curvesToQuadratic`, which picks one piece count that fits every master within 0.001 em. A glyph that differs (path counts, a line against a curve) stops the export, naming up to five glyphs and the reason | fontmake: `cu2qu` `fonts_to_quadratic`, and varLib refuses incompatible masters |
| Overlaps | Kept: a variable font interpolates each master as drawn. The `OVERLAP_SIMPLE` flag is not set | fontmake's default for variable fonts |
| Marks | `mark` and `mkmk` as in a static font, from the default master's anchors. An anchor whose x or y differs between masters is format 3, each varying coordinate with a VariationIndex table into GDEF's item variation store (GDEF 1.3, which also holds the glyph classes and the kerning deltas), its deltas from the masters' anchors of the same name; a master without that anchor is left out of its model, with a note. Checked with HarfBuzz: the variable GlyphsUnitTestSans3 shapes `A¨`, `a¨` and `A¨¨` exactly as the three static masters do | ufo2ft's mark feature writer with varLib; table layout per fontTools `otData.py` (`AnchorFormat3`, GDEF `VarStore`), read 12 December 2026 |
| Sparse glyphs | A glyph missing from a master varies between the masters that have it, through its own variation model; a glyph the default master lacks is left out | fontTools varLib |
| Deltas | The variation model (`designModel`, `src/core/variation.js`) gives one delta per region, each rounded before the next is taken from it (`model.deltas`, fontTools `getDeltas`), for every point and the four phantom points (`gvar`), every advance (`HVAR`), every vertical metric that differs between masters (`MVAR`) and every kerning pair (`GDEF` item variation store, pointed to from `GPOS` value records by VariationIndex tables) | fontTools varLib 4.69.1 |
| Axes | `fvar` gives each axis in user coordinates (the designspace `<axis>` minimum, default and maximum, or the masters' range when the designspace has none) and each `<instance>` as a named instance, its style name a new name record from ID 256. `avar` maps normalized user values to normalized design values at each axis `<map>` point; `STAT` 1.1 names the axes and their values, named from the named instances (below), with `Regular` as the elided name; when a variable italic is built beside it, both files add the `ital` axis value that pairs them (see Derived italics) | fontmake |
| Static tables | `head`, `hhea`, `maxp`, `OS/2`, `hmtx`, `cmap`, `name`, `post` and `glyf` are the default master's, as in a static TTF of it | fontmake |

Not done yet, and said in the export notes where they apply: CFF2 (a variable font with PostScript outlines), reading designspace axis labels (`STAT` names values from the instances instead), IUP optimisation (fontmake leaves out deltas that interpolation can infer; Stemma writes every point's delta, so its `gvar` is larger but draws the same), and hinting. `features.fea` comes from the default master, as fontmake takes it, and its own positions do not vary between masters (the anchors' do). A `wght` axis with no axis map whose values do not look like weights (Glyphs' stem-like 17 to 220, say) goes into `fvar` as it is, and the notes say to add an axis map; Stemma does not yet import the instances of a `.glyphs` file, from which glyphsLib derives one.

**STAT axis values.** Each design axis gets a format 1 value for every value the named instances take on it, and for its default; the default master's name counts as one more instance when no instance sits at the default. A value is named by the words its instances' names share that belong to that axis: a word belongs to an axis when every instance whose name has it sits at one value of that axis, and, when that holds for more than one axis, when it is a weight word (for `wght`) or a width word (for `wdth`), the names of the Google Fonts axis registry (`googlefonts/axisregistry`, `weight.textproto` and `width.textproto`, main, checked 12 December 2026) and their Glyphs spellings. A word steady on several axes and in neither list goes to the one axis it sits off the default on (Display alone at opsz 72). A modifier joins the word after it when together they name a weight or width (Extra Light, Semi Bold), and a word counts once per name. So `Bold SemiCondensed` names wght 700 Bold and wdth 85 SemiCondensed. Apps compose a style name from these values in axis order, so `Condensed Bold` on axes ordered wght, wdth reads Bold Condensed there. The default with no word is Regular (Normal on `wdth`), flagged elidable; any other value with no word is left out and named in the export notes. wght 400 is a format 3 value linked to 700 when both are named, as gftools writes. The italic names its weights and widths from the upright names, so both files of a pair agree.

**Checked against fontmake.** `scripts/make-variable-fixture.py` builds the variable font of `test/fixtures/export` with fontmake 3.12.2 and stores in `expected-variable.json` its tables, `fvar` axes and instances, `avar` segments and `STAT` axes, and, at all five masters, all three instances and two locations between them, what fontTools' instancer gives: every glyph's advance, area and bounds, every kerning pair and four varied metrics. `test/export-variable.test.js` builds the same font in Stemma and reads it back at each location, the outlines through opentype.js's own `gvar` and `avar` code, and the advances, kerning and metrics from the `HVAR`, `GPOS`, `GDEF` and `MVAR` bytes. Advances, kerning and metrics must be equal, bounds within 1 unit and areas within 0.5%. A negative control drops the axis map and the Medium instance no longer matches. The tests also cover a sparse glyph, an incompatible glyph, a one-master font, packed deltas and GlyphsUnitTestSans3, whose smart h, m and n must have glyphsLib's drawn-out outlines at each master. `scripts/check-fonts.py` (OTS and fontTools) passes on the variable fonts of the fixture, the sample font, GlyphsUnitTestSans and GlyphsUnitTestSans3, and `scripts/export-smoke.cjs` loads the sample font's variable font in Chromium at both ends of its weight axis.

## Proof samples and exact builds

Issue #86. A **sample** is a named proof: literal text, a size, a direction, a language, feature switches, what it is drawn from (the source, or a build named by its digest) and an **active occurrence**, an index into the text's characters (one per code point or `/name`, newlines left out). Because it is an index, a change of size or wrapping leaves it on the same letter. `sample save EVE EVE --at "last E"` names one; `sample recall EVE` shows it in the Proof scene, `sample next` and `sample prev` step the occurrence, and `sample cancel` puts back the proof text from before the recall. Samples are view state: none of this is an undo step, and they are saved with the project in `proof/samples.json`. The agent's `sample` tool does the same and has the same CLI spelling.

Every otf, ttf and variable export leaves a **receipt** per font in `proof/builds.json`: the file name, the SHA-256 of the exact bytes handed over, the font revision they were built from and the target (master, instance or derived italic id). The bytes of the last export stay in memory for the session. `sample compare EVE` compares the sample in the saved source with those bytes (`src/export/proof.js`): for each character, the glyph, the advance and the offset to the next glyph on both sides, the two gaps around the active occurrence, and the characters the binary's own `cmap` lacks, which stay missing whatever a fallback font could draw. The binary is read by opentype.js, independent of Stemma's table writers. Bytes the person hands back are named by digest, never by file name, so an earlier build saved under the same name is reported as superseded, with both digests; a build from an older revision is reported stale, and bytes Stemma never built are reported as unknown. `src/ui/binaryFace.js` loads a build into one isolated `FontFace` named after its digest, releases the previous one on replacement, and leaves none behind when a load fails; nothing is installed.

Not done yet: no shaping engine runs, so the comparison is a sequence of advances (one glyph per character through the cmap, with pair kerning), and substitutions, contextual alternates and mark positioning are not compared; it says so in its result (`measured: 'advances'`). An independent shaper for the tests (HarfBuzz) waits on Kim's decision about adding a dev dependency. The **Samples pane** (`src/ui/panels/samples.js`, on the rail) lists the saved samples with Recall, Compare and Delete, saves the Proof scene's text as a sample with its occurrence, and compares against the last build or against a font file the person picks, which it names by digest and draws the sample in through the isolated binary face. While a recalled sample shows, the Proof scene underlines its active occurrence in every master and size and steps it with Previous and Next in the proof bar, the same calls as `sample prev` and `sample next`; the session keeps it as `proofOccurrence` { sample, index, text }, view state like the proof text, and shows it only while the proof text is the sample's. A side-by-side view of the binary inside the Proof scene is not built yet. A build of a derived italic is compared against its upright after the glyph swaps, since the slant keeps every advance. The source side of a comparison is the last save; the result says when there are unsaved changes since.

## Versioning and integrity

- **Minor versions add.** Older Stemma versions keep unknown keys and files untouched when they save.
- **Major versions migrate.** The project is copied to `trash/` first, then migrated, and then `formatVersion` is bumped, unless the decision for that version shows the migration loses nothing (2.0, in Decisions).
- **Open runs a check.** It checks that the designspace and every UFO it names exist, that every glyph has a glyph id, and that node ids match across compatible masters. It also finishes or rolls back any unfinished journal. Problems appear in one list, with a fix for each.

## Decisions

- **Treatment types and anatomy tags are stored as `scheme:kebab` ids; format 2.0 (12 December 2026).** Kim's call, following the vocabulary ids of slice 10 (`docs/design/code-rubric.md`). A live treatment's `type`, an ending's `part` and the keys of `settings/treatments.json` are written as the concept's id (`treatment:ink-trap`, `anatomy:serif-part`) and read back into the code names the model uses (`inkTrap`, `serifPart`), in one place, `src/store/storedIds.js`. A name the vocabulary does not know is kept as written. The format goes to 2.0, so an older Stemma opens a new project read-only instead of misreading it. That gate is `stemma.json`: an exported UFO, or a plain UFO folder, has no manifest, and an older Stemma imports it with the treatment types it does not know. A 1.x project opens as it is (the reader takes either spelling), `report.migratedFrom` says so in the open notes, and the next save writes 2.0. A treatments file that lists a type both ways keeps the id spelling and reports a problem. It is not copied to `trash/` first, as the versioning section plans for major versions: every code name maps to one id and back, so nothing is lost. Checkpoint objects and proposal records keep what they recorded; new ones are written with ids. A glyph's snapshot also carries the hash its text had in 1.x where the two differ, so a checkpoint or proposal from before 2.0 still sees an unchanged glyph as unchanged (`sameHash` in `checkpoints.js`). History holds op steps, which keep code names. Glyph category, case and node types are not part of this decision and stay as they are.
- **An item variation store splits past 65,535 items (12 December 2026)** into further ItemVariationData tables (outer index 1, 2 ...), each listing only the regions its own items use, as the OpenType item variation store allows (fontTools `otData.py` `VarStore`: a count and 32-bit offsets of `VarData`, each with a 16-bit `ItemCount`, read 12 December 2026). Kerning and anchor deltas share GDEF's store, so a large, heavily kerned font with three or more masters could pass the limit; with two masters it can't, since one region gives at most 65,535 distinct non-zero rows. HVAR's implicitly mapped store stays one table and fails with a clear message instead, though a font has at most 65,535 glyphs anyway. A store under the limit is byte-identical to before.
- **STAT names axis values from the named instances, not from a built-in table of weights (12 December 2026).** The instances are the designer's own names, so `STAT` says what `fvar` says; the registry's words only settle which axis a word belongs to. Designspace axis labels, where a file has them, are the better source and come later.
- **An italic must be told apart from its upright by name (12 December 2026).** A recipe style name equal to its upright's, or adding only Regular, Roman, Upright or Normal, is refused when it is set. What a recipe adds is the words of its name that the upright's name lacks (Text Italic over Text Regular adds Italic). A variable italic whose recipe adds a word that already names an upright style (Bold Italic set on Regular, which would give Medium Bold Italic) is not built, with the reason, and the upright still is.
- **Variable fonts position marks too (12 December 2026)**, as the static fonts do, with every anchor coordinate that moves between masters varying through GDEF's one item variation store, shared with kerning. The lookups and glyph classes come from the default master's anchors, as fontmake takes them; a master that lacks an anchor is left out of that anchor's model rather than stopping the export.
- **The variable upright and italic are paired by a STAT ital axis value, not an ital axis in fvar (12 December 2026).** Each file stays one design (ital is not a variation axis in either), and apps that build a family from STAT read Roman, elidable and linked to Italic, in the upright, and Italic in the italic, as gftools writes for Google Fonts families. The upright is built after the italic so it links only to an italic that exists.
- **A variable italic slants every master by the default master's recipe (12 December 2026).** A variable font interpolates its masters, so they must share one slant and one set of swaps; the default master's recipe is the one a designer sets first and the one the static italic of the default style uses. It is a second file, `Family-Italic-VF.ttf`, not a `slnt` axis, matching how the static export pairs an italic with its upright.
- **The sample and recipe controls are rail panes for now (12 December 2026).** The Samples and Italic panes are two files on the panel host, so they land without waiting for decision 5 (UI now or after the Solid port) and move with the other panes if that decision changes them. The Proof scene keeps its text field; an in-scene comparison comes when the Proof scene itself moves to Solid.
- **Stepping lives in the Proof bar (12 December 2026).** Kim asked for everything finished overnight, so stepping between occurrences went into the Proof scene as it is today (one underline per master and size, Previous and Next in the bar) rather than waiting for its Solid move. It reads one new view-state root, `proofOccurrence`, set only by the files service's sample actions.
- **Static fonts position marks from anchors (12 December 2026)**, in `mark` and `mkmk` lookups, one per anchor name, after `kern` in the lookup list (issue #82). The tests read the tables back with their own reader (`test/support/gpos.js`) and place the stack. `scripts/check-marks.py` shapes the same fonts with HarfBuzz; it is a script beside the tests and not inside them, because the shaper question (decision 4) is still open. HarfBuzz through uharfbuzz 0.57.0 gave U at (0,0), the dieresis at (200,700) and the acute at (260,820). With mkmk off, the acute went to (260,700), and with the dieresis top anchor moved +12 it went to (272,820). OTS and fontTools 4.69.1 accept the OTF and the TTF.

Kim Granlund decided these on 11 December 2026.

- **UFO is the native format.** `.glyphs` is import and export only.
- **Sources live inside the project**, under `sources/`. Linked mode covers existing UFO repositories.
- **Agent history is committed to git.** The index is kept for good, and session detail for 90 days.
- **Review is triggered by glyph count only**, starting at 20 glyphs.
- **A designspace is always written**, even for one master.
- **Both the folder and a single-file `.stemma.zip` are offered.** The zip is the share format and the save format for Safari and Firefox.
- **Export and overlap removal always propose first.** Delete and decompose apply directly, with undo.
- **The unknown-word queue lives in `vocab/unknown.json` (11 December 2026, proposed in the agent evals PR).** It is state about the work, so it is JSON, not a log: one entry per word with its count, first and last time seen, up to five requests it came from, the tools that met it, and `open` or `resolved`. A save merges it with the file on disk, so another tab's words and counts survive. A word the vocabulary has since learned is marked `resolved` on open. The requests are the designer's own words; the next decision keeps them out of git. This is a minor-version addition, so the format stays 1.0 and older Stemma versions leave the file alone.
- **`vocab/` is ignored by git (Kim, 11 December 2026).** The unknown-word queue holds the designer's own requests, so it stays on their machine. Stemma writes `vocab/` into a new project's `.gitignore`, and adds the line once to an existing `.gitignore` that lacks it, leaving its other lines alone. The file is still saved, opened and zipped with the project.

Decided on 11 December 2026 while building checkpoints, proposals and `.glyphs` (Kim chose the header layout; the rest are working choices open to review):

- **File basics live in one menu under the Stemma name**, with the save state beside it (Kim's pick, screens exploration round 3).
- **An export the agent asks for is a proposal only the person accepts.** An export from the header menu is the person's own act and downloads at once.
- **Restore is an edit.** It is one `restoreGlyphs` step, exact (no rounding), undoable, and a proposal over the review threshold. An automatic checkpoint is taken before it.
- **Proposals are saved as their steps**, not their results, and rebuilt on open.
- **`.glyphs` goes through UFO.** Import converts to UFOs on glyphsLib's mapping and opens them; export reads the saved project.

Decided on 11 December 2026 while adding Glyphs 2 and `.glyphspackage` (working choices open to review, except where marked as Kim's):

- **One mapping to UFO.** Glyphs 2 files and packages are reshaped into Glyphs 3 data first, so there is one mapping to keep right.
- **The default master follows glyphsLib for Glyphs 3 files too.** Before this, a Glyphs 3 file without `Variable Font Origin` took its first master. Now the shared-style rule applies, so GlyphsUnitTestSans3 opens with Regular as the default, as glyphsLib and fontmake read it.
- **Packages export as a zip.** A browser cannot hand over a folder, so `Name.glyphspackage.zip` unzips to the package.
- **Glyphs 2 is read, not written.** Export writes Glyphs 3 only.
- **Smart components are live (Kim's choice).** They are a Stemma feature (glyph axes, smart layers, placements that interpolate), designed in `smart-components.md`, rather than drawn out into outlines on import.
- **11 December 2026: smart layers live in extra UFO layers** `com.stemma.smart.N`, and glyph axes, layer locations and placement values in the glyph lib under `com.stemma.glyphAxes`, `com.stemma.glyphLocation` and `com.stemma.componentValues`. The UFO zip export draws placements out.

Decided on 11 December 2026 while building OTF and TTF export (Kim approved adding a font-compiling library; the rest are working choices open to review):

- **opentype.js 2.0.1 builds the CFF table, and Stemma writes the rest.** opentype.js (MIT, 245 KB, 68 KB gzipped) is vendored in `src/vendor/opentype/` with its licence and hash, and loaded only when an OTF export runs. It writes CFF but neither `glyf` nor `GPOS`, and its other tables do not fit TrueType (its `hmtx` side bearings are 0, its `head` revision is fixed at 1.0), so every other table is Stemma's. fonteditor-core writes TrueType but not CFF and needs a bundler; fontkit only reads; fontmake through Pyodide is over 10 MB.
- **Exports follow fontmake's defaults**: overlaps merged, cu2qu at 0.001 em, ufo2ft's font-info fallbacks, `.notdef` first. A font built here and one built by fontmake from the same UFOs should agree, and the tests hold them to it.
- **A master's weight and width class come from its location** when its font info does not set them, so masters exported side by side do not all claim to be Regular. This differs from fontmake.
- **One export builds every master and instance**, zipped; `--only` builds one.
- **11 December 2026: an unmapped `wght` axis gives the weight class only when its values read as weight classes.** A Glyphs file with no Axis Location parameter imports with design values such as 17, 90 and 220, and writing those as `usWeightClass` gives values OpenType does not expect (Windows mishandles values under 250). Such fonts take the class from their style name, and the export notes say so. Instances in a `.glyphs` file are not imported yet, so their `weightClass` cannot be used; an axis map or the font info's weight class overrides the style name.

- **Project skills live in `skills/` (11 December 2026).** One Markdown file per chat skill, read when the project opens and never written by a save; a project skill replaces a built-in of the same name. See [skills](skills.md).
- **A save writes `skills/` only for an accepted skill proposal (11 December 2026).** The chat agent can propose a skill file (`writeSkill`); when the person saves it, the file is written or removed in the same journaled save as the font and synced to a linked folder like any other file. Ordinary saves still leave `skills/` alone.

Decided on 11 December 2026 while building variable font export (working choices open to review):

- **The variable font is TrueType (`glyf` and `gvar`).** It is fontmake's default for `-o variable`, every browser and OS reads it, and it needs nothing beyond what Stemma already writes. CFF2 would need a CFF2 writer; opentype.js does not write one.
- **Variable export follows fontmake**: overlaps kept, cu2qu across masters at 0.001 em, the default master's static tables, and a `STAT` that names the axes (its axis values, added later, come from the named instances). A glyph that is not compatible between masters stops the export, as fontmake does, rather than being left out.
- **Every point's delta is written (no IUP optimisation).** The font draws the same and is larger; optimising is a later step that the fontmake comparison can check.

Decided on 12 December 2026 while adding kerning groups (#73) and spacing links (#71) (working choices open to review):

- **Kerning lives on the masters, by glyph name.** `master.groups` and `master.kerning` are `groups.plist` and `kerning.plist` as read, so the round trip is lossless and the export, the `.glyphs` converters and the resolver read one shape. Names, not glyph ids, because UFO groups may list glyphs the font does not have; `renameGlyph` and `deleteGlyph` keep the names in step. A kerning edit carries the masters before and after, so it is one undo step like a glyph edit. This is the first slice of #60's project transaction: it covers kerning only.
- **Spacing links point at glyph ids and live in the glyph lib.** A shared link goes in the default master's glif (`com.stemma.metricsKeys`), a master's own link in that master's glif (`com.stemma.masterMetricsKeys`). The sidebearing numbers are written as before, so any UFO tool reads the spacing; only a refresh changes them.
Decided on 12 December 2026 while building derived italics (working choices open to review):

- **A derived italic is a recipe on the export, not a master.** It lives in `settings/font.json` (`derivedStyles`), keyed by the upright's target id, and is applied to a private copy at export.
- **The shear runs after decomposition and one overlap removal**, so emission does not merge overlaps again, and a rebuild gives the same bytes.
- **The angle is a right lean in degrees**; the font info and `post` take its negative, as UFO and OpenType count counter-clockwise.
- **Swap policy (Kim, 12 December 2026):** a swap exchanges drawings, advances and anchors between two named glyphs; Unicode, export eligibility and kerning stay with the names. A swap that cannot be applied cleanly (missing, excluded or smart glyph, or a component cycle) blocks its own italic rather than building half of it.

Decided on 12 December 2026 while building exact samples (working choices open to review):

- **A build is named by the SHA-256 of its bytes**, with the revision and target it came from, in `proof/builds.json` (the last 200). A file name never identifies a build.
- **Samples are view state, saved with the project in `proof/samples.json`**, not undo steps and not in the UFO.
- **The occurrence is an index into the sample's characters**, so it survives a change of size or wrapping. Issue #63's shared occurrence selection can take it over when it lands.
- **The bytes of the last export are kept in memory only.** After a reopen, compare asks for the file.

Decided on 12 December 2026 while building contextual alternates (issues #69 and #70; working choices open to review):

- **The calt rule lives on the default glyphs**, in the glyph lib as `com.stemma.alternates`, holding the alternate by glyph id. Setting it is an ordinary font operation (`setAlternates`, `deleteAlternates`), so it is reviewed, undone and checkpointed like any glyph edit without waiting for project-metadata undo (#60), and a rename of either glyph keeps the pair.
- **One bounded rule family**: class mode (`sub @Default @Default' by @ALT;`) or repeat mode (the same default twice), read left to right with the already-shaped glyph as context. Feature-language editing stays out.
- **A pairing whose names differ in base (C with Ccedilla.ss01) is a proposal**, never a direct edit, even when the counts agree.
- **Export refuses rather than guesses**: a calt block in `features.fea` beside a Stemma rule, a glyph of the rule left out of the font, or an alternate that is gone stops that font with the rule in the message.
- **The variable font carries the same lookup**; calt does not vary between masters.

Decided on 12 December 2026 while building project-field undo (issue #60; Kim had not answered the scope question, so the recommended first delivery was built and these are working choices open to review):

- **First-class fields: family name and master metrics**, plus what already rode on the masters record (masters, their zones, locations, kerning and groups), the default master, the designspace, and the derived-italic recipes. Font info beyond the family name, `features.fea` and other settings are not yet undo steps.
- **Typed fields, not paths.** `src/core/projectFields.js` lists the whole-value fields and makes leaf keys (`familyName`, `masters/<id>/metrics/<key>`, `derivedStyles/<id>` ...) from the fonts it compares. They change only through typed ops (`setFamilyName`, `setMaster`, `setDerivedStyle`, `restoreProject`); no caller, the model included, can name a property path. A missing `before` or `after` means absent, so absent, `null`, `[]` and `0` stay apart.
- **A written leaf that changed since is refused, not re-run.** Re-running a set over another change always succeeds and loses that change silently, so commit refuses the proposal (`stale-metadata`), names the field and its value now, and keeps it open to reject. A change the proposal does not write (another glyph, kerning, another master's metric) still lets it re-run as before, and the master set and the designspace keep #111's re-run.
- **A proposal with project fields is one atomic group**: accepted or rejected whole, with the reason in the refusal (`atomic-group`), because its glyph edits were made against those values and undo takes them back as one step.
- **One revision per commit, undo and redo**, even when glyphs, masters and fields change together.
- **The project's name in the manifest stays as it was** when the family is renamed: it names the project in the browser's list, and changes only when the person renames the project.
- **2026-12-12. Save as a copy (#88).** `save --as "Family"` (the Stemma menu's **Save as a copy**, the model tool's `project copy`) writes the open font, unsaved changes included, as a new project, then opens that copy as if from the project list: a fresh undo history and no linked folder. The store's `copy` first writes the original's saved files under a new id, re-based so sources kept beside the `.stemma` folder land beside the copy's, with a new `stemma.json` (new id, name and created date, and `copiedFrom: { id, name, at }`); `history/`, `objects/`, `proposals/` and `proof/builds.json` stay with the original, so unmodelled UFO files come along and nothing dangles. The font is renamed with `setFamilyName` on the copy only, outside the undo history and never as a proposal (instances that named the old family follow), and saved over that copy with the source file names the original already uses pinned, so the copy holds one set of sources. The session is not touched until that save succeeds: a failed copy or save moves the half-made copy to the trash (or says it could not) and leaves the open font, its history and its link exactly as they were, so a failed copy never relinks or renames the original. A name another saved project already has is refused, since `open NAME` could no longer tell them apart.
- **2026-12-12. Real families export as fontmake builds them (hands-on test with Work Sans, Intel One Mono, Playfair 2, Outfit and Lexend).** An instance at a master's location whose font would take the master's file name (same family and style, or PostScript name) is built once, from the instance (`instanceTwins` in `src/export/sources.js`), with a note, instead of refusing the whole export over the shared file name: Intel One Mono's designspace lists Light and Bold as both masters and instances, as many do, and fontmake -i builds the instances. `--masters` and `--only <master id>` still reach the master (a style name the two share is still ambiguous for `--only`). Three binary details now follow fontTools 4.69.1 (`_g_l_y_f.py` `Glyph.recalcBounds`, `_h_h_e_a.py` `recalc`, read 12 December 2026): a component's 2×2 is read as the F2Dot14 value the glyf table stores before bounds and side bearings are figured; a composite of empty glyphs (U+2800 placing an empty template) gets a 0, 0, 0, 0 box that head and hhea count; and a CFF glyph's bounds drop float noise below 1e-6 before they are floored. opentype.js, which writes only the CFF table here, is given no code points, since it refuses U+0000 on a glyph not named `.null` and older Glyphs sources encode `NULL` so.

Decided on 12 December 2026 while compiling `features.fea` (Kim's go-ahead in the project chat; working choices open to review):

- **A pure-JS port of feaLib, no dependency.** The parser and builder follow fontTools feaLib 4.69.1 (lookup grouping, `AnySubst` promotion, chained rule merging, `aalt`, GDEF inference, feature record order) so a font compiles as fontmake compiles it; the cases fontmake and HarfBuzz agree on are the test.
- **ufo2ft's skip mode.** A feature the file defines is the file's; Stemma's kern, mark and mkmk for it are generated only where the block has a `# Automatic Code` line. Stemma's calt rule beside a `calt` block still refuses, as before.
- **No `languagesystem` means DFLT and latn**, for the file's features and the generated ones. A deliberate difference: fontmake registers the file's features for DFLT alone, but ufo2ft's kern writer adds `script latn` for Latin kerning, so Latin text in fontmake's font finds a latn script with kern alone and loses mark, mkmk and the file's features.
- **Known differences, kept for now:** with only DFLT declared (or none), ufo2ft also writes `abvm` and `blwm` for marks whose Unicode script extensions include an Indic, USE or Khmer script, and its kern writer registers kerning only under the scripts of the kerned glyphs (so not under `cyrl` for Latin pairs); both need Unicode script data that Stemma does not carry yet. Mixed single, ligature and `by NULL` rules in one run are all kept, where feaLib 4.69.1 splits the lookup and registers only its last piece.
- **Generated kerning ignores marks**, with pairs that involve a mark in a lookup of their own, and **each mkmk lookup has a mark filtering set**, as ufo2ft writes them. This changes the GPOS bytes of every font with kerning or anchors.
- **GDEF classes only for glyphs in a lookup**, unless the file has `table GDEF`.
- **The variable font takes the default master's `features.fea`**, as fontmake does.
- **Stemma's calt rule beside a `calt` block in an included file is refused** too, as one in `features.fea` itself already was.
- **Not yet:** variable values, device tables and `conditionset` (refused with the line), and the `BASE`, `OS/2`, `head`, `hhea`, `vhea`, `vmtx` and `STAT` table blocks (left out with a note). Macintosh name records are Mac OS Roman, as fontTools writes them.

## Built so far

Built: UFO 3 and designspace reading and writing, the manifest, settings, history with 90-day pruning, journaled saves, the zip, the OPFS store worker, linked-folder sync (PR 4); save, open and export as commands, the agent's `project` tool and the Stemma menu in the header; checkpoints, `objects/` and saved proposals; Glyphs 3 `.glyphs` import and export; Glyphs 2 `.glyphs` import and `.glyphspackage` import and export.

Not built yet: recipes, the project eval set, `$schema` files, the full open check, cleaning up unused objects, editing smart components, variable values and device tables in `features.fea`, CFF2 variable fonts and WOFF2, and remembering a linked folder across page reloads.

Added in the font export PR: static OTF and TTF export of masters and instances (`src/export/`).

Added in the variable font PR: `export variable`, one variable TrueType font from every master (`src/export/variable.js`, `src/export/vartables.js`).

Added in the feature compiler PR: `features.fea` compiled into OTF, TTF and variable fonts (`src/formats/fea.js`, `src/export/feaBuild.js`, `src/export/layout.js`, `src/export/features.js`).

Added in the agent evals PR: `vocab/unknown.json`, written by Save and read by Open (`src/vocab/queue.js`, `saveProject(fs, font, { unknownWords, unknownWordsBase })`).

## Sources

All checked on 11 December 2026.

- [Glyph Interchange Format (GLIF), UFO 3](https://unifiedfontobject.org/versions/ufo3/glyphs/glif/): identifiers must be unique among all identifiers in a glyph. `smooth` may be set on every point type except `offcurve`. `move` must be the first point of a contour. `qcurve` uses TrueType implied on-curve points. `lib` holds one dictionary with reverse-domain keys.
- [UFO 3 conventions](https://unifiedfontobject.org/versions/ufo3/conventions/): the user-name-to-file-name algorithm (illegal characters, `_` after capitals, a leading `_` for reserved names, the 255-character limit, and a 15-digit counter on clashes). Stemma follows fontTools' list of illegal characters, so its names match the files fontTools writes.
- [UFO 3 specification](https://unifiedfontobject.org/versions/ufo3/): `metainfo.plist`, `fontinfo.plist`, `lib.plist`, `layercontents.plist` and `glyphs/contents.plist`.
- [designspaceLib document XML structure](https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html), fontTools: axis `minimum`, `maximum` and `default` are user-space values, and `<dimension xvalue>` is a design-space value. `<map input output>` maps user space to design space. A source's `<lib>`, `<info>` and `<features>` are deprecated in 5.0 but still read, so Stemma keeps them.
- [createSyncAccessHandle()](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createSyncAccessHandle), MDN: it works only inside dedicated Web Workers, and only for files in the origin private file system.
- [Origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system), MDN: OPFS is private to the origin, invisible to the user, and subject to storage quotas. Clearing site data deletes it.
- [Glyphs file format, versions 2 and 3](https://github.com/schriftgestalt/GlyphsSDK/tree/Glyphs3/GlyphsFileFormat), Glyphs SDK: `GlyphsFileFormatv2.md` (the format Glyphs 2 writes, called version 1 there) for the Glyphs 2 keys above, and `GlyphsFileFormatv3.md` for packages (`fontinfo.plist`, `order.plist`, `UIState.plist`, `glyphs/*.glyph`; shown as one file in Finder).
- [glyphsLib 6.17.2](https://pypi.org/project/glyphsLib/6.17.2/), Apache License 2.0: `parser.py` `load_glyphspackage`, `classes.py` (`GSNode.read`, `GSFontMaster.name`, `smartComponentPoleMapping`), `builder/axes.py` (default axes, `get_regular_master`). Its test files are the fixtures in `test/fixtures/glyphs`.
- [FileSystemHandle.move()](https://caniuse.com/mdn-api_filesystemhandle_move), caniuse: full support in Firefox 111+ and Safari 15.2+, and partial support in Chrome and Edge 102+. Stemma removes the target first and falls back to copying, so a rename works either way.
- [File System Access](https://web-platform-dx.github.io/web-features-explorer/features/file-system-access), web-features: supported in Chrome and Edge 86+. Firefox's standards position is negative, and Safari opposes it on security grounds, so linked folders are a Chromium extra.
- [Directory selection from file input](https://caniuse.com/input-file-directory), caniuse: `webkitdirectory` works in Chrome, Edge, Firefox and Safari on desktop.
- Checked by running: fontTools 4 reads the saved UFOs with validation on, `fontmake -m StemmaTest.designspace -o variable` builds the sample, and a UFO written by fontTools (`test/fixtures/external`) round-trips with no changes except the point a test moves.
- [glyphsLib 6.17.2](https://pypi.org/project/glyphsLib/6.17.2/), checked on 11 December 2026 by reading its source and running it: `builder/paths.py` moves a closed path's last node to the front; `builder/groups.py` and `builder/kerning.py` map `rightKerningGroup` (Glyphs 3 `kernRight`) and `@MMK_L_` to `public.kern1.`; `classes.py` `GSFontMaster._get_metric` takes the first metric of a type, filter or not, and `GSLayer` defaults its width to 600; `builder/glyph.py` writes the export flag as `com.schriftgestaltung.Glyphs.Export` unless `write_skipexportglyphs` is set. Its test file GlyphsUnitTestSans3.glyphs (Apache License 2.0) is the import fixture.
- Web Crypto SHA-256 (`crypto.subtle.digest`), checked by running on 11 December 2026: the tests run it in Node 22 and a browser run of save, checkpoint, restore and export ran it in Chromium on localhost.
- [OpenType 1.9.1](https://learn.microsoft.com/en-us/typography/opentype/spec/), Microsoft, read on 11 December 2026 for the export: the table directory, table checksums and `checkSumAdjustment` (0xB1B0AFBA minus the font's sum); `head` (`indexToLocFormat`, `macStyle`), `hhea` (side-bearing extremes count only glyphs with contours), `maxp` 0.5 for CFF and 1.0 for TrueType, `OS/2` version 4, `hmtx`, `cmap` formats 4 and 12, `name`, `post` 2.0 and 3.0, `glyf` simple and composite glyphs (flags, `OVERLAP_SIMPLE`, F2Dot14 transforms) and `loca`, and `GPOS` PairPos format 1 (16-bit PairSet offsets) and Extension lookups (32-bit).
- [ufo2ft 3.11.0](https://pypi.org/project/ufo2ft/3.11.0/), read on 11 December 2026: `fontInfoData.py` for the fallbacks (typo line gap `max(int(upm * 1.2) - ascender + descender, 0)`, hhea and win ascent `ascender + typoLineGap`, `fsType` [2], vendor four spaces, underline `upm * -0.075` and `upm * 0.05`, `.notdef` box), `outlineCompiler.py` for `head`, `OS/2` (sub- and superscript defaults from AFDKO, strikeout `xHeight * 0.6`) and `macStyle` from `styleMapStyleName`; `instantiator.py` for the width class from `wdth`.
- [fontTools 4.69.1](https://pypi.org/project/fonttools/4.69.1/), read and run on 11 December 2026: `cu2qu/cu2qu.py` (ported), `varLib/models.py` VariationModel (ported, and checked against its master scalars on five masters), the OS/2 Unicode ranges and code page rules, and the 258 standard Macintosh glyph names (generated into `src/export/data.js`).
- [opentype.js 2.0.1](https://www.npmjs.com/package/opentype.js/v/2.0.1), MIT, published 10 December 2026, read on 11 December 2026: `makeCFFTable` writes CFF; there is no `glyf` or `GPOS` writer; `makeHmtxTable` writes `leftSideBearing || 0`.
- Checked by running, 11 December 2026: fontmake 3.12.2 with `--overlaps-backend pathops` on `test/fixtures/export` (16 fonts compared, above); OTS through opentype-sanitizer and fontTools on every exported font; Chromium's `FontFace` loads the sample font's OTF and TTF and lays out "nov" at the advance widths.

Variable fonts (11 December 2026): fontTools 4.69.1, read that day as installed with fontmake 3.12.2: `fontTools/varLib/__init__.py` (what goes in `fvar`, `avar`, `STAT`, `gvar`, `HVAR` and `MVAR`; `_add_stat` names the axes only), `fontTools/varLib/models.py` (`getDeltas` rounds each delta before the next), `fontTools/cu2qu/cu2qu.py` (`curves_to_quadratic`) and `fontTools/ttLib/tables/TupleVariation.py` (packed deltas: `0x80` zero runs, `0x40` word runs, 64 to a run; a point count of 0 means every point). The OpenType chapters on learn.microsoft.com could not be fetched from the build session, so the table layouts rest on fontTools' readers and on OTS and fontTools accepting every font built (`scripts/check-fonts.py`).

Features (12 December 2026): the [OpenType Feature File Specification](https://github.com/adobe-type-tools/afdko/blob/develop/docs/OpenTypeFeatureFileSpecification.md), document version 1.27, read that day; fontTools 4.69.1 `feaLib/parser.py`, `feaLib/builder.py` and `otlLib/builder.py` (ported: lookup grouping, substitution promotion, chained rules, class pair subtables, GDEF inference) and ufo2ft 3.11.0 `featureWriters/` (skip mode and `# Automatic Code`, include directories, the kern and mark lookups' flags and filtering sets), read and run that day with fontmake 3.12.2 and uharfbuzz 0.57.0.
