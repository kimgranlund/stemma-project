# Masters, axes and named instances

Issues #66 (create or duplicate a master, edit its metrics) and #67 (author axes, mappings and named instances). The logic, the agent and the CLI are built; the master and designspace panels wait for the Solid migration.

## Model

- **Master** `{ id, name, location, metrics, zones?, ufo }`. The id is fixed (UFO lib `com.stemma.masterId`); the name is a label. `location` is in design coordinates. `zones` holds a signed overshoot per metric (`xHeight: 12` reaches 12 units above the x-height, `baseline: -12` 12 below); it is read from and written to `postscriptBlueValues` and `postscriptOtherBlues` when every zone has an end on a metric, and otherwise those keys stay as written in `fontinfo`.
- **Axis** `{ id, tag, name, minimum, default, maximum, hidden?, inner }`. Range and default are user coordinates; the `<map>` elements in `inner` turn user into design coordinates (designspace format 5, fontTools `Doc/source/designspaceLib/xml.rst`, read 12 December 2026). Other children (`<labelname>`, `<labels>`) are kept.
- **Instance** `{ id, styleName, familyName?, location: { tag: { user } | { design } }, linkedMaster?, attrs, extra, src? }`. Each coordinate stays in the space it was written in, so a `uservalue` is written back as a `uservalue`. `src` is the element as read and is written back byte for byte until an operation replaces the record. An instance placed by a location label or a `yvalue` is kept as written, marked unsupported, reported by export and never edited.
- **Ids** for axes and instances are written to the designspace `<lib>` under `com.stemma.designspace` (`axisIds`, `instanceIds`, `links`), and only when they differ from the ones a reader assigns (`axis1`, `inst1` ... in order), so an untouched file stays as it was. A new id is past every id in use, so a deleted instance's id is never reused.

## Operations

`master` namespace: `addMaster`, `deleteMaster`, `setMaster`, `setDefaultMaster`, `setLocations`. `designspace` namespace: `addAxis`, `setAxis`, `deleteAxis`, `addInstance`, `setInstance`, `deleteInstance`. All are font operations in the one registry, so `describe`, the CLI (`edit addMaster name=Condensed location.wdth=25 from=Regular`) and the model's `edit` tool spell them with no extra code. Every one checks the final designspace (`designspaceProblems` in `src/core/designspace.js`) and fails with no change. Lowercase tags outside the registered five, and registered axes outside their usual range, are warnings.

## Undo and proposals

Undo entries and proposals carry a `meta` record, the before and after of `font.masters`, `font.defaultMaster` and `font.designspace`, next to the glyph changes, so adding a master and its layers in every glyph is one step. This is a first slice of #60's typed project changes, limited to the fields these operations change; #60 can generalise it. A proposal with a `meta` record is accepted or rejected whole, and re-runs on the current font when the masters or designspace changed while it was open (stale when the re-run fails). Master and designspace edits are exact: rounding does not touch duplicated outlines.

## Decisions

- **One master at a location (12 December 2026).** Two masters at the same final location are refused, as the issue asks; a named instance may share a master's location and name.
- **Instances keep their coordinate space (12 December 2026).** A fixed instance stays where it was put in the space it was given in; changing a map moves the design location of a user-space instance. Only an instance linked to a master follows it.
- **A swap is one operation (12 December 2026).** `setLocations` moves several masters and the default in one step, because a designspace check after each single move would see two masters at one location halfway through.
- **Duplicates copy unmodelled UFO files on save (12 December 2026).** Kerning, groups, features and background layers are copied once from the donor's folder; a file already in the new folder is never overwritten, and no folder is deleted.
- **Structural edits in one master (12 December 2026).** Kim decided that a structural edit may run in one master as an explicit opt-in (the step's scope "this"; the decision is in `agent-tool-api.md`, PR #107). The master and designspace operations are not affected: they always run on the whole font, and a duplicated master starts compatible with its donor, so a one-master edit after it is what the opt-in is for.
- **The Masters pane (12 December 2026).** A rail panel (`src/ui/panels/masters.js`, Solid) lists the masters with their design locations (and user values where a map makes them differ), the axes with their user ranges and maps, the named instances in user coordinates or the master they follow, and any designspace problem. Each change in it is one of the operations above through `edit`, so it is one undo step with a CLI spelling, and a failure is shown in the pane rather than changing anything. Because a structural repair may now run in one master, the pane also lists, per master, the glyphs whose layer is out of step with the default master's (or missing), and a click opens that glyph in that master. Compatibility is judged against the default master and cached per glyph record, so an unchanged glyph is not checked again. An axis' default is not edited here: it follows the default master (Make default). New axes are added by the agent or the CLI for now.
- **Zone feedback reads each master's own zones (#78, the feedback half; 12 December 2026).** `zoneHits` in `src/core/checks.js` puts every node near a zone in one of the issue's three classes: on the metric line, inside the zone (both ends included, so cap 700 +16 takes 716 and not 717; baseline −16 takes −16 and not −17), or outside it, and a node between two close zones belongs to the one it is in. "Near" (within the zone's depth beyond its edge, or as far on the other side of the line) only keeps the list short; it is not a fourth class. Handles are left out and smoothness plays no part. The drawn outline is read, so every listed node can be selected; components and live treatments are not. The agent sees overshoots past a zone's edge through `check` (code `outsideZone`); a node on the other side of the line shows only in the pane, because serifs and brackets sit there on purpose, the designer in a Zones pane per master. The canvas overlay, and with it the issue's "two zoom levels" check, comes with the canvas work.

## Not done yet

- The Masters pane has no form for a new axis or an axis map, and no interpolation scrubber yet (the landmarks thread adds it).

- The active master is not saved with the project, so reopening starts on the default master.
- Discrete axes (`values=`) are read as they were before and refused by the designspace check when an operation runs.
- Unregistered-tag and range advice is from the OpenType axis registry as summarised in the code; learn.microsoft.com is not reachable from this environment, so the registry page itself was not re-read for this change.
- Glyphs custom parameters for axes and instances are not converted.
