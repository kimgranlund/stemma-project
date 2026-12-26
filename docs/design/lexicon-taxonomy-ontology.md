# Stemma lexicon, taxonomy and ontology

Status: spec.
Purpose: The designer vocabulary: SKOS-style schemes, the ontology of the font model, and how a word in a request resolves to an id.

> Exported from the live design doc: https://claude.ai/artifact/NkyTa6VNcfjKBbiSDQLD4S

2026-12-11 · Kim Granlund

## Summary

Stemma needs six linked structures, kept in one vocabulary source that the agent, the tool API, the UI and the file importers all read. A chat request like "add ink-bleed wells to all sharp corners 80 deg or more" only works when every word in it resolves to an id: a treatment, an element type and a measured property with a defined convention.

1. **Lexicon.** Every label a person or file might use, mapped to one concept. "Ink-bleed well", "ink trap" and "light trap" are one concept.
1. **Controlled vocabularies.** Closed value sets such as node type, glyph category and layer kind. These become the enums in tool schemas.
1. **Taxonomies.** Is-a hierarchies: glyph classification, point and segment kinds, contour features, letterform anatomy and corner treatments.
1. **Ontology.** The classes of the model (font, axis, master, glyph, layer, path, node, component and so on), their properties with units, the relations between them and the constraints that hold, such as compatibility across masters.
1. **Derived concepts and selectors.** Properties computed from geometry, such as corner angle, convexity, extremum and handle tension, plus a selector grammar that combines them. This is how words like "sharp" become queries.
1. **Crosswalks.** Exact and close matches from each Stemma concept to Glyphs v4, UFO 3, designspace 5, OpenType and SVG terms.

The recommended shape is SKOS-style concept records in JSON (id, preferred label, alternative labels, definition, scope note, broader, related, matches) for layers 1 to 3 and 6, and a typed schema for layer 4. Tool enums, the agent's glossary and the format mappers are generated from them, so a term is defined in exactly one place.

## Knowledge-organization layers

Each layer adds one kind of structure to the one below it, following the usual knowledge-organization ladder (term list, controlled vocabulary, taxonomy, thesaurus, ontology) described by ANSI/NISO Z39.19 and ISO 25964 and encoded by W3C SKOS. Stemma needs all of them, but only the ontology needs a full typed schema; the rest fit in flat concept records.

| Layer | Adds | Stemma artifact | Example | Main consumer |
|---|---|---|---|---|
| Lexicon | Every surface form mapped to a concept | `prefLabel`, `altLabel`, `hiddenLabel` on each concept | "ink-bleed well", "light trap" → `inkTrap` | Agent's term resolver, search |
| Controlled vocabulary | Closed value sets, one meaning per value | Schemes such as `nodeType`, `layerKind`, `glyphCategory` | `nodeType` = corner, smooth, tangent, g2 | Tool parameter enums, file mappers |
| Taxonomy | Is-a hierarchy (`broader`, `narrower`) | Concept trees per scheme | `inkTrap` is a kind of `cornerTreatment` | Selectors that match a whole branch |
| Thesaurus | Associative links and scope notes | `related`, `scopeNote`, `excludes` | `inkTrap` related to `junction`; excludes `counter` | Agent disambiguation, help text |
| Ontology | Classes, properties with units, relations with cardinality, constraints | Typed schema (TypeScript or JSON Schema) | A `Layer` has many `Path`s; a `Path` has ≥ 1 `Node` | Model, operations, checks |
| Crosswalk | Matches to outside schemes | `exactMatch`, `closeMatch` per concept | `node` exactMatch `ufo:point[type!=offcurve]` | Importers, exporters, agent explanations |

Two rules keep the layers from drifting apart. First, the ontology's class and enum names are concept ids from the vocabulary, so a schema field can't use a word the vocabulary doesn't define. Second, a concept enters only with evidence, such as a file format field, a user utterance or a disputed term, so the vocabulary grows from use rather than from a wish list. Full RDF or OWL is not needed: the agent and the tools read JSON, and the inferences Stemma needs (branch membership, label resolution, unit conversion) are simple enough to code directly.

## Core ontology

The ontology has about 20 classes in a containment tree, with a few cross-references that matter more than the tree itself. The key one: a glyph's drawing lives on layers, and each layer is drawn for one master, so every edit names a glyph, a master and the ids inside that layer.

_Diagram: Stemma core ontology · containment from font to node (see the live doc)._

Stemma adds four editing objects on top of the file model. A selection is a set of point ids, an operation is a named pure function on a layer, a proposal is the agent's list of operations waiting for accept, and a check is a rule that returns warnings.

### Relations

| Relation | From → to | Count | What it lets the agent infer |
|---|---|---|---|
| has axis | Font → Axis | 0 or more | The dimensions masters and instances are placed on |
| located at | Master, Instance, intermediate layer → axis values | one value per axis | Which master is nearest a requested style |
| has glyph | Font → Glyph | 0 or more | Scope of "all glyphs" |
| has layer | Glyph → Layer | one per master, plus extra layers | Where an edit lands |
| drawn for | Layer → Master | exactly 1 | Which layers to visit for "in all masters" |
| corresponds to | Point → Point in another master's layer | 1 to 1, by index or id | Compatibility; structural edits must run everywhere |
| has shape | Layer → Path or Component | ordered | Drawing order and path index |
| has point | Path → Point | ordered, cyclic if closed | Segments, start node, direction |
| bounds segment | Node → Segment | 2 per segment | Corners, extremes, insert positions |
| references | Component → Glyph | exactly 1 | Editing a base glyph changes every glyph that uses it |
| attaches to | Anchor `_top` on a mark → anchor `top` on a base | by name | Which marks sit on which letters |
| member of | Glyph → kerning group, OT class | 0 or more | Spacing and feature scope |
| tagged as | Point or Segment → anatomy part | 0 or more | "The bowl of b" resolves to points |
| treated with | Corner → treatment instance | 0 or 1 | Which corners already carry an ink trap |

### Constraints the checks enforce

- Every layer of a glyph that is drawn for a master has the same paths, point counts, node types and start nodes as the others (compatibility).
- Each curve segment has exactly two handles, and a closed path starts at a node.
- Components never reference themselves, directly or through other glyphs.
- Outer contours run counterclockwise and counters clockwise, checked rather than enforced while drawing.
- Point ids are unique within a layer and survive every operation that doesn't delete the point.

## Properties and units

Every property is either stored (written to the file) or derived (computed from stored values and never saved). The agent can read both, but operations write only stored properties. Units are fixed per property so a number in a tool call never needs guessing.

### Unit conventions

| Quantity | Unit and convention |
|---|---|
| Glyph coordinates, lengths, widths | Font units, y up, relative to the em of `unitsPerEm` (usually 1000) |
| Angles | Degrees, counterclockwise from the positive x axis, like UFO guidelines |
| Axis positions as a person types them | User space, the axis's own scale (weight 100 to 900, width 75 to 125) |
| Axis positions inside the model | Design space, the values masters are drawn at, linked to user space by the axis map |
| Normalized position | -1 to 0 to 1, as OpenType variation tables store it; derived only |
| Segment parameter t | 0 to 1 along a segment; "middle" means arc-length midpoint unless t is given |
| Handle tension | Ratio 0 to 1 of handle length to the distance from its node to the Tunni point |

### Stored properties by class

| Class | Stored properties |
|---|---|
| Font | familyName, unitsPerEm, versionMajor and minor, designer, date, customParameters, lib |
| Axis | name, tag (4 letters), minimum, default, maximum or discrete values, map (user to design), hidden |
| Master | name, location (axis to design value), metric values (ascender, capHeight, xHeight, baseline, descender, italicAngle), alignment zones, stem values |
| Instance | name, familyName, styleName, location, exports (static and/or variable), naming fields |
| Glyph | name, unicodes, category, subCategory, case, script, export flag, leftKerningGroup, rightKerningGroup, glyph axes (for smart components), tags |
| Layer | id, kind, masterId, coordinates (brace) or axis range (bracket), width, vertWidth, shapes, anchors, guides, hints, background |
| Path | id, closed, points (ordered, cyclic), attributes such as stroke settings |
| Point | id, x, y, kind (node or handle), nodeType, name, anatomy tags |
| Component | id, ref (glyph name), transform (scale, rotation, offset), anchor, alignment, glyph axis values |
| Anchor | name (top, _top, caret_1 and so on), x, y |
| Guide | x, y, angle, name, scope (layer or master) |
| Kerning pair | left (glyph or group), right (glyph or group), value per master, exception flag |
| OpenType feature | tag (liga, kern, smcp…), code, automatic flag; classes and prefixes alongside |

### Derived properties the agent queries

| Element | Derived properties |
|---|---|
| Segment | type (line, cubic, quadratic), arc length, bounding box, extrema t-values, inflection t-values, curvature at ends, handle tensions, Tunni point |
| Node (as corner) | turnAngle (the size of the turn, 0 to 180), signedTurn (-180 to 180, positive bends toward the ink), cornerAngle (180 minus the absolute turn, the opening a person sees), side (convex or concave), continuity (G0, G1, G2), isExtremum |
| Path | direction (counterclockwise or clockwise), role (outer or counter), area, bounding box, nodeCount, isCompatible |
| Layer | bounds, left and right sidebearings (LSB, RSB), stem widths found, overlaps, warnings |
| Glyph | compatibility across masters, component depth, used-by list (who references it) |

## Taxonomies

Stemma needs seven hierarchies. Glyph classification is faceted (several independent trees applied together), and the rest are single trees. Each node in a tree is a concept id, so a selector naming a branch, such as `cornerTreatment`, matches everything under it.

### 1. Glyph classification (faceted)

| Facet | Values | Source |
|---|---|---|
| Category | Letter, Mark, Number, Punctuation, Symbol, Separator, Space, Other | Glyphs glyph data |
| Subcategory | 34 values, including Uppercase, Lowercase, Smallcaps, Ligature, Nonspacing, Spacing, SpacingCombining, DecimalDigit, Fraction, Currency, Dash, Quote, Parenthesis, Arrow, Math, Superscript | Glyphs glyph data |
| Case | upper, lower, smallCaps, minor, none | Glyphs case filter |
| Script | Latin, Greek, Cyrillic, Arabic, Hebrew, Devanagari, Han and about 80 more | Glyphs glyph data, Unicode |
| GDEF class | base (1), ligature (2), mark (3), component (4) | OpenType GDEF |
| Construction | drawn, composite (components only), mixed, smart part, corner part | Stemma; Glyphs naming prefixes `_part.`, `_corner.` |

### 2. Points and segments

- point
    - node (on-curve)
        - corner
        - smooth (G1)
            - tangent (smooth where one side is a line)
        - super-smooth (G2)
    - handle (off-curve)
- segment (derived)
    - line
    - cubic curve
    - quadratic curve (read and preserved in v1)
    - reserved: quartic, Hobby, spiral (Glyphs v4 codes u, h, r)

### 3. Layers

- layer
    - master layer (one per master per glyph)
    - intermediate layer (Glyphs "brace", a sparse source at a design-space point)
    - alternate layer (Glyphs "bracket", swaps shapes past an axis threshold; designspace rule)
    - background layer (reference, never exported)
    - color layer (COLR palette layers, SVG color glyphs)

### 4. Contours

- path
    - closed path
        - outer contour (counterclockwise)
        - counter contour (clockwise)
    - open path (dropped at export, or stroked in Glyphs 4)

### 5. Geometric details (derived, computed from points)

- corner
    - convex corner (outside corner, bends toward the ink)
        - acute, right, obtuse (by cornerAngle under 85, 85 to 95, over 95 degrees; the three do not overlap)
    - concave corner (inside corner; the crotch of a junction)
- extremum (horizontal or vertical extreme point)
- inflection
- straight run (a line segment, or a curve within tolerance of one)
- overlap (two contours that intersect)

### 6. Letterform anatomy (roles on points and segments)

- stroke: stem, bar (crossbar), arm, leg, diagonal, hairline, spine, tail, ear, link, shoulder, arch
- enclosure: bowl, counter (closed), aperture (open counter), loop, eye
- ending: terminal (ball, teardrop, flared, sheared, hooked), serif (bracketed, slab, hairline, wedge), spur, finial
- meeting: junction, apex, vertex, crotch
- vertical zone: overshoot, ascender, descender, x-height, cap height

Anatomy can't be computed reliably, so it is stored as tags on points and segments (in UFO this fits the point `name` or the lib). The agent proposes tags from shape and glyph name, and a person confirms them once per master set.

### 7. Treatments (geometry an operation adds)

- cornerTreatment
    - inkTrap (alt labels: ink-bleed well, light trap, notch)
    - roundCorner (fillet)
    - chamfer (bevel)
    - cornerComponent (a Glyphs `_corner.` part placed on a node)
- endingTreatment
    - serif (built as a live slab or bracketed serif at a tagged ending; corner or segment components later)
    - capComponent (Glyphs `_cap.` parts on open-path ends)
- contourTreatment
    - offset (expand or contract)
    - roughen, round all corners, simplify

Treatments are a separate tree from anatomy because the same word can name both a part and an action. A serif is an anatomy part when the agent reads a glyph, and a treatment when it adds one.

## Lexicon and crosswalk

Stemma's preferred terms follow Glyphs where Glyphs is clear, because most type designers arrive speaking Glyphs, and fall back to UFO or OpenType where Glyphs is vague. Every other column is an alternative label that resolves to the same concept.

| Stemma term (prefLabel) | Glyphs v4 | UFO 3 | Designspace 5 / OpenType | SVG | Other labels people use |
|---|---|---|---|---|---|
| font | GSFont | font (UFO package) | font file | — | typeface, family, project |
| axis | axis | — | `<axis>`; fvar axis | — | dimension, variation axis |
| master | GSFontMaster | one UFO, or a UFO layer | `<source>` | — | source, drawn style |
| instance | GSInstance | — | `<instance>`; named instance | — | style, exported style |
| glyph | GSGlyph | glyph (.glif) | glyph | `<symbol>` | character (loose), letter (loose) |
| layer | GSLayer | glyph in a layer set | sparse source | — | master drawing |
| intermediate layer | brace layer `{90}` | sparse layer | sparse source | — | brace, intermediate master |
| alternate layer | bracket layer `[]` | — | `<rule>` with `<sub>` | — | bracket, switching shapes |
| path | GSPath | contour | contour | one subpath of `<path d>` | outline, shape (loose) |
| node | GSNode type l, c, q | point with type line, curve, qcurve, move | on-curve point | endpoint of M, L, C, Q | point, anchor point (Illustrator) |
| handle | GSNode type o | point type offcurve | off-curve point | control point of C, Q | BCP, off-curve, control point |
| smooth | smooth flag | `smooth="yes"` | — | `S` reflects, but is not the same | G1, curve point |
| super-smooth | G2 / star node | — | — | — | G2, curvature continuous |
| start node | first node | first point | — | `M` point | start point |
| component | GSComponent | `<component base>` | composite glyph | `<use href>` | reference, composite |
| smart component | smart glyph, glyph axes | — | variable component (proposed) | — | smart part |
| corner component | `_corner.` glyph | — | — | — | corner part |
| anchor | GSAnchor | `<anchor>` | mark/base anchor in GPOS | — | attachment point |
| guide | GSGuide | `<guideline>` | — | — | guideline |
| advance width | width | `<advance width>` | hmtx advanceWidth | — | width, set width |
| sidebearing | LSB, RSB | derived | hmtx lsb | — | side bearing, bearing (spacing is the broader concept) |
| kerning group | left/right kerning group | `public.kern1.` / `kern2.` group | kern class | — | kerning class |
| OpenType feature | GSFeature | features.fea | feature tag | — | OT feature, feature code |
| ink trap | corner component (one use) | — | — | — | ink-bleed well, light trap (notch is one of its shapes, not a label) |

### Terms that collide

These words mean different things in different sources or in casual speech. Within one scheme a word has one meaning, with an `excludes` note. Across schemes a word may have one sense per scheme, and the context picks it: `resolve('serif', { expect: 'anatomy' })` is the serif part, while the bare word is the serif treatment, because a concept id always resolves to itself first. With two equally good senses and no context, the resolver returns nothing and lists the candidates instead of guessing.

| Word | Stemma meaning | Not to be confused with |
|---|---|---|
| feature | An OpenType feature (liga, kern, smcp) | Shape parts (use anatomy part) and added geometry (use treatment) |
| layer | A glyph layer in the model | SVG render groups such as #outline (call them render layers) |
| component | A glyph placed by reference in another glyph | GDEF class 4 (call it GDEF component) and UI components |
| point | Either a node or a handle | Use node or handle when the difference matters |
| corner | A node seen with its in and out tangents | Corner component (a part placed on a node) and the corner node type |
| smooth | The G1 constraint on a node | SVG `S`, which reflects a handle but stores no constraint |
| source | Alt label of master | A source file, or a citation |
| weight | The wght axis | Stroke thickness (call it stem width) |
| class | An OpenType glyph class in feature code | Kerning group, glyph category |
| instance | An exported style at an axis location | An object instance in code |
| counter | Enclosed white space inside a letter | Counter contour (the clockwise path that draws it) |
| serif | The serif treatment (by id); the serif anatomy part in selectors | Context decides: `:at(serif)` and `point[serif]` read the anatomy part |
| export | The export operation | Instance (an exported style) |
| tight | Not resolved yet | Not sharp; "tighten" and "tighter" are the spacing words |

## Selectors and derived concepts

The agent turns words into a selector, runs it as a query, and shows the matches before it changes anything. A selector has four parts, each drawn from the vocabulary, so it can't name something the model doesn't have.

| Part | Chooses | Values come from | Example |
|---|---|---|---|
| Scope | Which glyphs and masters | Glyph classification facets, glyph names, selection | `glyphs(category=Letter, case=lower)`, `masters(all)` |
| Element | What kind of thing | Ontology classes and taxonomy branches | `nodes`, `corners`, `segments(cubic)`, `paths(counter)` |
| Predicate | Which of those | Stored and derived properties, with units | `side=concave`, `turnAngle>=80`, `tension<0.55` |
| Role | Optional anatomy filter | Anatomy tags | `role=junction`, `role=bowl` |

Written out, a selector reads like `glyphs(case=lower).masters(all).corners(side=concave, turnAngle>=80)`. The sibling tool API thread owns the exact syntax; this doc owns the names and their meanings.

### Corner angle convention

Angles on corners are the most error-prone part of the vocabulary, because people say "80 degrees" meaning either the turn or the opening. Stemma stores both and fixes their meaning.

- **turnAngle** is how far the direction changes at the node, from 0 to 180 degrees, whichever way it turns. Selectors and the definition agree: `turnAngle>=80` matches turns of 80° or more on either side.
- **signedTurn** is the same turn with its sign, from -180 to 180 degrees. On a correctly directed contour, positive means the corner bends toward the ink (convex).
- **cornerAngle** is the opening a person sees, 180 minus the absolute turn, from 0 to 180 degrees. A smaller cornerAngle is a sharper corner.
- **side** is convex (an outside corner) or concave (an inside corner, such as the crotch where the arms of v meet).

When a request pairs "sharp" with "N degrees or more", the agent reads it as turnAngle of at least N, which is cornerAngle of at most 180 minus N. Every proposal states the reading it used, for example "corners turning 80° or more (opening 100° or less)", so a wrong reading is caught before accept. Kim confirmed this reading on 11 December 2026. The 80° in that request was only an example, so angle thresholds are always parameters taken from the request, never fixed values in the vocabulary.

### Vague words with defaults

| Word | Default reading | Parameter that overrides it |
|---|---|---|
| sharp | A turn of 85° or more (`turnAngle>=85`, the font's `sharpCornerTurn`) | turnAngle or cornerAngle threshold |
| middle of a curve | Arc-length midpoint of the segment | `t` |
| all | Every master, and every glyph in scope | `masters`, scope |
| this, here | The current selection, else the current glyph and master | explicit ids |
| rounder | Closer to a circle: handle tension toward 0.55, keeping nodes | tension target |
| squarer, fuller | Raise handle tension toward 0.75 | tension target |
| flatter | Lower handle tension toward 0.45 | tension target |
| a bit, slightly | 10 units, or 5% of a tension or angle range | explicit amount |
| tighter, tighten | Both sidebearings 10 units smaller | explicit amount |
| looser, loosen | Both sidebearings 10 units larger | explicit amount |

Defaults live in the vocabulary next to the concept, not in the agent's prompt, so they can be tuned per project and shown to the person. Each `default` has one typed shape, `{ property, op, value, unit, setting }`. When it names a font setting, as sharp names `sharpCornerTurn`, the selector reads the setting and the validator checks that the two values agree.

## How the agent and tool API use it

One vocabulary file generates five things, so the agent, the tools and the UI can't disagree about a word.

1. **Tool schemas.** Every enum parameter (node type, layer kind, treatment, glyph category) is generated from a scheme, and every property in a selector is checked against the ontology.
1. **The agent's glossary.** Preferred labels, definitions, scope notes and `excludes` notes go into the agent's context, compact enough to load every session.
1. **The term resolver.** A lookup from every alt label and hidden label to a concept id. It runs before planning, so "ink-bleed well" reaches the planner as `inkTrap`. An unknown word goes to a review queue instead of being guessed.
1. **UI labels and help.** Inspector field names and tooltips use the same prefLabel and definition.
1. **Format mappers.** The crosswalk drives reading and writing `.glyphs`, UFO and designspace files, and the SVG render.

### Worked examples

| Request | Resolved terms | Plan |
|---|---|---|
| "Add a point in the middle of this curve" | point → node; middle → arc-length midpoint; this curve → the selected segment | `insertNode(segment, at: arcLength 0.5)`, run in all masters at the matching t so the glyph stays compatible |
| "Make the corner at the top of A smooth" | corner → node; top of A → the node with the highest y in glyph A; smooth → nodeType smooth | `setNodeType(node, smooth)` in all masters, because node type is structural |
| "Add ink-bleed wells to all sharp corners 80 deg or more" | ink-bleed well → `inkTrap` (a cornerTreatment); sharp corners → corners; 80 deg or more → turnAngle ≥ 80; all → every glyph and master; ink traps apply to concave corners only | Query `glyphs(all).masters(all).corners(side=concave, turnAngle>=80)`, show the matches, then propose `applyTreatment(inkTrap, corners, depth, width)` in all masters, since it adds nodes |
| "Make the bowl of b rounder" | bowl → anatomy tag on b's points (inferred, then confirmed); rounder → handle tension toward a circle | Tag the bowl if untagged, then `setTension(segments of bowl, 0.55)` in each master |
| "Tighten the spacing of round lowercase" | spacing → sidebearings; round lowercase → glyphs with case=lower whose sides are curves (o, c, e, d, b, p, q) | Propose a sidebearing change per glyph per master, shown in a text line before accept |

The ink trap example shows why taxonomy matters. The vocabulary knows that `inkTrap` applies only to concave corners at a junction, so the agent narrows "all sharp corners" to the corners where an ink trap makes sense. It says so in the proposal instead of cutting notches into the outside points of every A and V.

### Runtime shape in the browser

Stemma runs entirely in the browser, and its tools are composable JavaScript functions, so the vocabulary is runtime data, not just documentation.

- **Vocabulary as modules.** Each scheme is a JSON module the app imports at startup. The term resolver, enum lists and glossary are built from it in memory, and TypeScript types for tool parameters are generated from the same files at build time.
- **The model is plain data.** Fonts, layers and points are plain objects keyed by stable ids, with no class instances or methods. That makes them structured-cloneable, so a layer can be posted to a Web Worker and back without conversion.
- **Every vocabulary term maps to a function.** Each derived property (turnAngle, cornerAngle, side, tension, isExtremum) is a pure function of a layer, such as `cornerAngle(layer, nodeId)`. Each selector part is a function that filters ids, and each treatment is an operation function. Selectors compose by chaining these functions.
- **Heavy queries run in workers.** A query over every glyph and master, such as the ink trap example, is split by glyph across a worker pool. Derived properties are cached per layer revision so a repeat query is cheap.
- **The main thread only renders and applies.** Workers return ids, measurements and proposed operations. The main thread previews them in the SVG canvas and applies them on accept as one undo step.
- **Files open in the browser.** `.glyphs`, UFO and designspace files are read and written through the File System Access API where it exists, and through file pickers and downloads elsewhere. Parsing runs in a worker using the crosswalk.

## Files, governance and next steps

The vocabulary should live in the repo as one JSON file per scheme, with a validator in CI. The same files ship to the browser as modules the app loads at runtime. A concept record looks like this:

```json
{
  "id": "inkTrap",
  "scheme": "treatment",
  "prefLabel": "ink trap",
  "altLabel": ["ink-bleed well", "light trap"],
  "definition": "A notch cut into a concave corner where strokes meet, so ink or light spread fills it instead of closing the join.",
  "scopeNote": "Applies to concave corners at junctions. Excludes rounding of convex corners.",
  "broader": ["cornerTreatment"],
  "related": ["junction", "cornerComponent"],
  "excludes": [{"neighbor": "roundCorner", "statement": "Cuts into the ink at an inside corner; it does not round an outside corner."}],
  "params": {"depth": "font units", "width": "font units", "angle": "degrees"},
  "closeMatch": ["glyphs:cornerComponent"],
  "evidence": ["Kim's request, 11 Dec 2026"]
}
```

### Rules for growing it

- **Ids never change.** Labels can be renamed; old labels move to `hiddenLabel` so old chats and files still resolve.
- **A concept needs evidence.** A file-format field, a user request or a disputed term. No speculative terms.
- **Unknown words are logged.** When the resolver can't map a word, it is queued for review, and the answer becomes an alt label or a new concept.
- **Plurals are not labels.** The resolver finds "corners" from "corner", so a hand-stored plural fails validation.
- **Schemes start with:** `model` (ontology classes), `nodeType`, `segmentType`, `layerKind`, `glyphCategory`, `glyphSubcategory`, `case`, `script`, `gdefClass`, `geometricDetail`, `anatomy`, `treatment`, `unit`, `operation` (owned with the tool API thread).
- **One check per rule.** The validator fails on unknown or malformed record keys, labels shared by two concepts in one scheme, ids that do not resolve to themselves, dangling links, cycles in `broader`, `test` strings that do not parse, untyped `default` and `params`, treatments without `appliesTo`, match strings without a known prefix, operations whose effects or master scope differ from the registry, and enums in tool schemas that are not concept ids. Operations named before they exist carry `"status": "planned"`.
- **Sourced terms point at the knowledge base.** A `kb` field lists the matching concept ids in the sourced ontology in `kimgranlund/stemma-prototype` (for example `metrics:advance-width`), which holds the citations.

### Decisions

Kim Granlund decided these on 11 December 2026.

- **Corner angles:** the convention above is confirmed. When no number is given, "sharp" means a turn of 85° or more.
- **Anatomy tags:** the agent infers them from geometry, and the person confirms them once per glyph.
- **UI terms:** Glyphs terms are used where Glyphs and UFO differ (master, guide), and the UFO names are kept as alt labels.
- **Languages:** labels are English only for now, and the structure is ready for more languages.
- **Treatment defaults:** they are stored per font, and each request can override them.

Added 11 December 2026, from the vocabulary review:

- **Word senses are per scheme.** A word may name one concept per scheme; context (`expect`) chooses, ids win without context, and a tie is never guessed.
- **turnAngle is unsigned.** It is the size of the turn, 0 to 180°, in the definition, the measure and selectors alike; `signedTurn` keeps the sign and `side` names it. This removes a definition that said signed while selectors compared the absolute value.
- **Corner classes do not overlap.** Acute is an opening under 85°, right-angle 85° to 95°, obtuse over 95°, as this doc already said.
- **Misleading labels removed.** "export" (instance), "tight" (sharp), "angle" (corner), "height" (y), "notch" (ink trap), "harmonize handles" (balance handles); "curve" now means a cubic segment.
- **Spacing and metrics terms added** as property concepts with `kb` links: spacing, sidebearing, LSB, RSB, advance width, kerning, units per em, baseline, x-height, cap height, ascender, descender, italic angle and stem width (planned until a measure exists), plus the vague words tighter and looser.

Added 11 December 2026, bringing in the prototype's knowledge:

- **kb on an operation means the same job or a narrower one.** The linked concept's contract then applies to the operation and is tested. A loose resemblance is not a kb link: `connectEnds`, `correctDirection`, `attachTreatment` and `addStroke` have none. The two component links (`addComponent`, `decomposeComponents`) are not contract-tested yet, because the checkers read paths only. `transform` links both `operation:move-points` and `operation:transform-points`, since it does both. On other schemes `kb` keeps its looser meaning, a related sourced concept.
- **kb ids are checked against a snapshot.** `test/fixtures/prototype/kb-ids.json` lists every concept id at one prototype commit; `npm run validate` fails on a kb id it does not hold, and `npm run kb-coverage` reports coverage both ways.

Added 14 December 2026, for drawing from a reference image (`reference-images.md`):

- **Two new schemes: `designQuality` and `classification`.** `designQuality` is a thesaurus of the measurable facets the reference tool's scoring matrix compares. `classification` is a taxonomy of Google Fonts genres, historical classes and the ten IBM family classes, judged and never measured. Every concept links by `kb` to the prototype's sourced concept. A label that would add a sense to an existing word gets a fuller form instead ("serif typeface", "slab serif typeface"), so "add serifs" still resolves to the treatment.

### Next steps

1. Agree the operation names with the tool API thread so the `operation` scheme and the API share ids.
1. Write the first vocabulary files for the schemes above and a validator, once committing to the repo is approved.
1. Test the resolver on 50 real requests and record every word it couldn't map. `vocab.scan(sentence)` now finds the known phrases in a request and returns the leftover words, which is the tool for this.
1. ~~Persist the unknown-word queue with the request it came from.~~ Done (11 December 2026): each session keeps a queue (`src/vocab/queue.js`) fed by `describe`, `find` and `apply` misses, holding only words that occur in the designer's request, and it is saved in the project as `vocab/unknown.json`. The CLI lists it with `words`. The agent eval set found the first real gap: "super-smooth" (Glyphs' plain word for a G2 node) is not a label of `g2`.
1. Add `script`, `glyphSubcategory` and `gdefClass`, generated from Glyphs glyph data, and replace match strings with structured targets when the UFO importer starts.

## Comparing numeral details

In the [ornamental numeral pilot](ornamental-numerals.md), identify the part first, then describe its shape and any curl separately. “Upper” identifies an ending on that occurrence. For a curled ball, both readings must belong to that ending. The digit's other terminal cannot supply the curl.

Read the stroke towards its tip with y increasing upwards. Trace the bend where the stroke begins to turn back. **Inward** bends towards the main body of the digit, **outward** away from it. Record clockwise or counterclockwise rotation separately. Mirroring the drawing reverses rotation but keeps an inward bend inward. Use `terminal curl` alone if the bend is clear but its direction is uncertain. Bare “curl” leaves even the location open and goes to the unknown-word queue.

These are visual judgements on Regular samples from [Google Fonts](https://github.com/google/fonts/tree/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl), checked 2026-12-22 for [#787](https://github.com/kimgranlund/stemma-project/issues/787).

| Sample | How to read the evidence |
|---|---|
| Codystar 2 and Pacifico 2 | Each isolated dot in Codystar can be marked as a detached dot. Record its shape separately. Pacifico's upper end is a rounded cap, continuous with the stroke and without a bulb. |
| Bonbon 2 and 5 | On the 2 the upper stroke curls inward. On the 5 the top stroke turns outward above the digit and the lower ending curls inward. Each is a terminal curl regardless of the tip shape. |
| Bilbo Swash Caps 4 | The extended sweep on the crossbar illustrates a swash. Use the more specific swash terminal only when the flourish forms an ending. Length alone is insufficient. See [Ilene Strizver's examples of swash locations](https://creativepro.com/typetalk-choosing-and-using-swash-characters/). |
| Bungee Inline 2 and Monoton 2 | One inset channel in a broad stroke gives an observed inline. Several lines building up the stroke give line-fill. [Bungee's designer](https://djr.com/bungee) shows the separate inline, outline and shade layers. Appearance alone cannot identify the operation. |

## Decisions

- **2026-12-14. The decisions this doc shaped are recorded where they are enforced.** The vocabulary's shape and governance ("Files, governance and next steps" above) is decided in code and checks: `npm run validate` runs `scripts/validate-vocab.mjs`, and unknown words are queued, never guessed. New decisions about the vocabulary go here, dated.
- **2026-12-14. A `specimen` scheme for ingesting type specimens.** Panel kinds, detached parts and their shapes, terminal shapes, line-fill and the rubric's categories; its words take fuller names where a bare word already means something in Stemma (panel, card, position, detail, setting, mark). Reasons and the rest of the design are in `specimen-ingestion.md`.
- **2026-12-15. The code's own words get a glossary, outside the runtime vocabulary (issue #416).** The context review found surface, layer and part each used in several senses in code and docs, and door, caller, font job and intent defined nowhere. `docs/glossary.md` holds them, one meaning each; it is a doc and not a scheme in `src/vocab/schemes/`, because every scheme there is loaded at run time and the agent's resolver would read engineering words as design terms. Second senses were renamed in prose: a module's rank is a tier, `src/tools/` is the tool table, a painted area of the chrome is a chrome part, base and overlay are material layers. Code keys that would cost a migration (`layer` in `module.json` and `PARTS`) stay as aliases. The `terms` lint check (rule N9) holds one row per term, a designer word homed at its scheme, and no retired phrase anywhere an agent reads.
- **2026-12-19. Only a length may leave its default out (#520; accepted by Kim on 20 December 2026).** The validator let any treatment param with a unit go without a default, though only a length can be derived by its treatment (an inline's end wall matches its side walls). `defaultProblem` in `scripts/vocab-params.mjs` now asks every other unit for a default of its own type, and `test/vocab.test.js` shows it refuse each wrong kind.
- **2026-12-22. Resolve numeral observations in the specimen scheme (#787).** Keep a dot independent of its shape and a terminal curl independent of the ending shape. A swash may extend a stroke away from an ending. “Inline” with `expect: 'specimen'` selects the observed channel. Without context the existing treatment id still wins.
- **2026-12-22. `describe` reads a typeface class's plain name by rule.** Asked to "make this a script font", the agent looked up `script`, was told that nothing has that name, and said so to the designer, though "script typeface" is a concept. `vocab.style` now tries a class's label with "typeface" added, or with "font", "face", "type" or "typeface" taken off.
  - **Where it asks:** `describe` alone, after the word has no sense of its own and is no command. A word looked up by itself is a question about the word. In a sentence, a selector, `apply` or a numeral phrase, "display" is no typeface, so `resolve`, `senses` and `scan` are as before.
  - **Bare words it answers:** `script`, `handwriting`, `display`, `headline`, `decorative` and `geometric`, since each is a class's label without its last word. The answer names the class and defines it, so a reader sees which sense it is. They are no longer queued by `describe`: a word with a definition is not unknown. `gothic`, `cursive`, `brush` and `modern` are no label's first word, and are queued as before.
  - **What stays:** an entry already open in a project's queue stays for a person, and `apply script` still says that it is not built and queues the word, since that asks for a treatment and not for a meaning. The tool's description, "reported, never guessed", stays true: the rule reads labels and guesses none.
  - **Why not labels:** the sealed phrase benchmark pins the scheme files, so no label could be added when this was written (#906). Once it can, the rule stays, since it also covers classes added later.
- **2026-12-25. "Oldstyle" names a kind of figure too (Kim's yes to the knowledge list, group A).** It was read only as the humanist class of typeface. The `specimen` scheme now holds the oldstyle figure, since the glyph category scheme keeps to Glyphs' own values. `describe` answers the bare word with both senses. `resolve` and `scan` no longer pick one unless they are told which kind of word to expect, and a numeral request that says "oldstyle" is asked which is meant. The name endings `.osf` and `.tosf` are Glyphs' (its figure sets tutorial, read 14 December 2026; `src/core/nameFeatures.js`).
- **2026-12-25. "Rounder" is closer to a circle, "squarer" its opposite, and "fuller" keeps longer handles (Kim).** Rounder was a tension of 0.75 with "fuller" as another word for it, and "squarer" stood with "flatter" at 0.55. Now rounder is 0.55, squarer and fuller 0.75 ("less round" goes with them), and flatter 0.45, below a circle, which is the builder's number and not Kim's. On a curve that stands between, such as the n's arch, "rounder" and "squarer" move the handles the other way than before. Flatter is under the 0.55 to 0.75 that [the curve spec](bezier-editor-spec.md) calls usual; `check` says nothing at that value. "Super-smooth" is a word for a G2 node now, and the recorded runs that asked for it as an unknown word are listed in `evals/replay-drift.json`.
- **2026-12-25. The letter parts a designer names have words, and close words carry a note that tells them apart (Kim's yes to the knowledge list, groups C and D).** The `anatomy` scheme gains tail, ear, link, loop, eye and finial. Like arm and leg they are tags, which no operation writes yet, so finding one finds nothing and is no error. Where uses differ the narrower one is taken: a loop only on a two-storey g, though cursive b, l and p have them too ([FontShop, Typeface Anatomy](https://www.aiga.org/sites/default/files/2023-10/Handout4C.3_TypefaceAnatomy.pdf), which has ear, eye, link, loop and tail; [Wikipedia, Typeface anatomy](https://en.wikipedia.org/wiki/Typeface_anatomy) for the tail of j and y; both read 25 December 2026). No page that could be opened defines finial; the wording is a web search's summary of the same day. Eye is a kind of counter and finial a kind of terminal, where the sketch above sets them side by side: every eye is a counter. Words were added to weight (a place on the `wght` axis is a name, not a thickness), inline, observed inline, rounded cap, ball and teardrop endings, component, and stem width (measured square to a diagonal). "Spur" and "flare" are left out: the evals use them as words Stemma does not know. A numeral request may name any letter part (`observable`), so "a 9 with a tail" now searches and finds nothing where it asked what a tail is, as "arm" did before.
- **2026-12-26. Style words, italics, small caps and caption sizes say what to change (Kim, in a worksheet).** Kim approved a reading of warm, crisp, elegant, friendly and newspaper; of what to correct in an italic and which letters change form; of the height and weight of small caps; and of what changes and what stays at about 6 to 9 points. They are concepts in `src/vocab/schemes/vague.json` and `case.json`, read with `define`. The drafts were general practice with no source opened, so Kim's approval is what they rest on; the spellings, links and the words that introduce each text are the lead's.
  - *A style word names a direction and no amount,* so it has no `default`, and its note tells the agent to propose from it and let the person pick. Nothing but that note holds the agent to it.
  - *An italic's letter forms are for a serif face.* For a sans Kim settled none: it is slanted and corrected as above, and a letter changes form only when asked.
  - *Seen elsewhere.* In the numeral lookup a known word that is no trait of a figure is refused where an unknown one was asked about, so "a 2 with an elegant ball terminal" is now refused, as "sharp ball terminal" was.
  - *Why the `vague` scheme.* `find` refuses a word of it and does not queue it as unknown; in a scheme of its own it would be queued (tried in review). The ids `vague:italic` and `vague:caption-size` stay for good.
  - *Check:* `test/vocab.test.js` holds each approved text word for word.

## Sources

Checked on 11 December 2026.

- [UFO 3 GLIF specification](https://unifiedfontobject.org/versions/ufo3/glyphs/glif/)
- [Designspace XML format, fontTools](https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html)
- [OpenType GDEF table](https://learn.microsoft.com/en-gb/typography/OpenType/spec/gdef)
- [SVG 2 paths](https://www.w3.org/TR/SVG2/paths.html)
- [SKOS reference, W3C](https://www.w3.org/TR/skos-reference/)
- [Glyphs glyph data categories, glyphs-reader source](https://docs.rs/glyphs-reader/0.5.0/src/glyphs_reader/glyphdata.rs.html) and [Glyphs handbook: filtering](https://handbook.glyphsapp.com/filtering/)
- [Glyphs study for Stemma](https://claude.ai/artifact/6V18yvyABXMcUy8xxdH4er) and [Stemma Bezier path editor spec](https://claude.ai/artifact/1c6GzSCCxvzPB7x8k9L4Ss)
