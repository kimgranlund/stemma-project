# Ornamental numerals

Status: spec.
Purpose: Find a detail on a specific numeral, compare its construction across designs and test what a reference adds to an original drawing.

[Track delivery in #785](https://github.com/kimgranlund/stemma-project/issues/785). This describes the pilot to build. Today's [specimen reader](specimen-ingestion.md) already measures and labels a page. A saved page alone cannot answer the following request across sources.

> Show me three ways to curl the upper ball terminal of a 2. Which of those designs repeats it on 3 and 5?

Show up to three distinct families, with a source and the matching detail for each. For each family, check 3 and 5 in the **same style and instance**. Say which are missing or uncertain. Follow with “Use the second example's ball-to-stroke ratio on my 2” to test a separate, reversible edit.

For the pilot, cover Latin digits 0–9 (U+0030 through U+0039), concentrating on 2, 3 and 5. Preserve lining, oldstyle, proportional, tabular and alternate forms where known. The [full character sets](#full-character-sets) are available for reference discovery. Defer classifying other scripts, crawling, embeddings, new drawing operations and a gallery UI. No live web search is needed to use an installed collection.

## Vocabulary

Use the [designer vocabulary](lexicon-taxonomy-ontology.md) and its existing resolver. The ontology connects a source to observations, an observation to one glyph occurrence, and a detail to a part of that occurrence. The taxonomy groups characteristics independently of period, genre, weight, contrast and proportion. The lexicon resolves names and aliases within a scheme. Keep old ids stable, ask on ties and queue unknowns for review.

| Facet | What a reviewer marks | Counterexample |
|---|---|---|
| Ending | Locate an `anatomy:terminal` and classify its shape, e.g. `specimen:ball-terminal` or `specimen:teardrop-terminal` | A detached dot is no evidence of an attached ball |
| Curl | On that same ending, record inward or outward relative to the digit body and the turn from stroke to tip in y-up coordinates | A curl at the other end cannot qualify the ball |
| Extension | A swash extending the stroke, its origin and direction. Use `specimen:swash-terminal` only for an ending | A long ordinary diagonal alone is insufficient |
| Interior | Distinguish a channel inset in a solid stroke from repeated lines filling an envelope (`specimen:line-fill`) | A printed shadow or outline alone establishes neither |

Add missing terms only with cited examples, definitions, exclusions and tests. Use an observed inline characteristic distinct from the executable `treatment:inline`. A printed effect cannot establish how it was produced. An uncertain direction stays unknown. Classifying a specimen never confirms anatomy on the working font (SD7).

## Observation contract

Keep `specimen-record/1` readable and unchanged. Add a versioned observation alongside it. An immutable collection revision plus observation id identifies one occurrence. Multiple photos, alternates and axis settings get separate observations. Never join by family name, character or glyph order alone.

| Field group | Required meaning |
|---|---|
| Identity | Stable source, family, style and occurrence ids. Record release, script, character, figure form, features and axis coordinates where known. Unknown scope cannot satisfy an exact filter. |
| Locator | For an image, pin the record id and digest, image hash, page, panel, glyph id and pixel box. For a font, pin the file digest, face, glyph id within that file and rendering settings. Parts have local ids and their own regions. |
| Claim | Subject (occurrence or part), vocabulary id, state, optional value with unit and method, basis, evidence locator, reviewer or producer, review status and version. Keep source statements, measurements and judgements separate. |
| State | Present, absent after inspection, unknown, or inapplicable. Missing evidence means unknown. Preserve disputed readings and exclude unresolved claims from confirmed matches. |
| Review | Pending, accepted or rejected per claim, including identity. Record why, who and when. Corrections supersede an earlier reading with a traceable revision. |

For example, a labelled 2 can have an upper part with an accepted ball and a lower part with an accepted inward curl. It qualifies for “2 with a ball and a curl somewhere”. It fails “2 with a curled ball”. Resolve all qualifiers of one detail against the same part before grouping results.

Measure ball diameter perpendicular to the incoming stroke at the widest part of the bulb. Divide by the local adjoining stroke width before the flare, measured normal to the stroke. Store both widths in the same units, sample locations, axis convention and method revision. Withhold the ratio for ambiguous joins, clipping or inadequate resolution. Never assign a set median to an individual glyph. Keep raw line pitch in its original units. Compare across sizes only with a named common denominator.

### Reading and validating version 1

The [validator](../../src/reference/observation.js) takes an array of `glyph-observation/1` objects and returns a list of field errors. See the [round-trip examples](../../test/observation.test.js). Pass `checkObservations(rows, { pins, vocab })` the installed vocabulary and an independent map keyed by occurrence id. Each pin contains `sourceId`, `release`, `instance` and `locator`. Obtain pins from the trusted revision before inspecting submitted rows. Copying a locator from a row would let a stale citation validate itself.

- Use `null` for unknown release, family id, style id, form, spacing, alternate, axes or features. Use an empty map for known empty settings. Record both axes and feature values by four-character tag.
- For images, resolve the glyph id through `await specimenLocators(record)`. Page is the zero-based image index. Record digest covers the UTF-8 canonical JSON of the complete record. Image hash covers the original bytes. Use `sha256:` followed by 64 lowercase hex digits. A record without a hash remains readable. Reacquire the source before citing it.
- For fonts, supply the file digest, zero-based face index, nonzero glyph id, bounds and rendering settings from the selected face. Add its `glyphCount` to the pin. Use `ppem: null` for unhinted vector outlines. Source adapters verify file bytes, glyph selection and mapping.
- Glyph and part boxes are absolute `[xMin, yMin, xMax, yMax]` with exclusive upper bounds. Image coordinates are integer pixels increasing down the page. Font coordinates are font units increasing upwards. Each part id is local to its occurrence.
- `identity` and each unique `(partId, concept)` claim's `history` start at revision 1. Append a revision for each change with the producer, method and version, basis, review decision, actor, reason and UTC time to the second. Each revision cites its occurrence, part (null for the whole glyph) and record or file digest. Identity uses a digit string or null. A measured present part can carry raw ball widths or line pitch with sample positions in the same coordinate space.
- Use canonical specimen trait ids, anatomy, design qualities or geometric details for claims. A channel is `specimen:observed-inline`. A drawing operation, panel kind or set score cannot describe a visible part.
- On validated rows, `confirmedDetail(row, '2', 'head', ['specimen:ball-terminal', 'specimen:inward-curl'])` requires accepted, undisputed identity and both present traits on that part. A later pending, rejected or disputed revision blocks the earlier reading. A source statement alone cannot confirm a match. Omit part and concepts to check only the digit.

### Extracting labelled pages

Call [extractNumerals](../../src/reference/numerals.js) on a saved page after specimen labelling. Supply the authorized original bytes in page order, a decoder, source id, release (or null), UTC extraction time and vocabulary. The adapter checks hashes before decoding. It returns observations, trusted pins for checking them and flags keyed by glyph id. The record links each glyph to its line. Each part box and sample is in absolute image coordinates.

To confirm a label, key a review by glyph id and repeat its glyph id, exact character and current record digest in the review. Include the role, decision, dispute flag, reviewer, UTC time and reason. Use the review to supply known instance fields, including alternate and style. A label alone stays pending. Mark captions, prices, page numbers, fragments and fused strings at review. Currency labels also exclude the line. A panel edge within one pixel or a degraded reading withholds the digit and widths. Reviewers still need to catch unmarked joins and determine whether a label is a page number.

The [local sampler](../../src/reference/ballSamples.js) requires a single stable arm on rings 1.4 and 1.8 bulb radii out. It takes the widest of three perpendicular cuts near the centre and requires a stable stroke width across cuts from 1.3 through 2 radii before reporting the width at 1.6. Tiny bulbs, disconnected marks and unstable cuts have no ratio. All extracted traits await inspection. The [tests](../../test/numerals.test.js) exercise offset panels, multiple pages, repeated labels, corrections and polarity.

## Acquisition

Maintain a matrix of digit × characteristic × form, counting distinct families and explicit negative examples. Prioritise empty cells. Expand designer terms through the lexicon and search for foundry character sets, alternate tables and specimen PDFs, for example `"ornamental numerals" "character set" filetype:pdf`. Follow reposts to the original. Record rejected candidates and why. A promotional claim can guide discovery but cannot establish a glyph match.

1. Record publisher, creator, family, release, URL, access date, page or feature, licence evidence and separate permissions to store, process, display and redistribute each asset and derivative. Unknown permission denies that use. Keep only permitted metadata for unavailable material. Deduplicate by digest and group related releases before splitting the benchmark.
2. **Specimens.** Run `reference specimen` and `reference label` on permitted images. Preserve measured and corrected readings, isolate repeated digits and mark cropped, fused or illegible examples. Resolve the label against a specific crop. A caption, price, page number or fused string cannot supply a single-digit match.
3. **Fonts.** Use permitted, versioned font inputs and record the actual glyph selected for each configured digit. Capture default and alternate output separately. Verify the rendered glyph against its claimed mapping. Unsupported features, missing glyphs and fallback fonts cannot become examples.
4. Review the glyph and part evidence. A second reviewer checks every held-out example independently. Adjudicate disagreements before scoring, retain both readings and report exclusions. Keep private assets outside distributable fixtures.

### Full character sets

The [offline inventory](../../evals/references/character-sets.json) covers the default instance of every file in the [approved ledger](../../evals/references/numeral-sources.csv). Use it to find candidates for a drawing. The numeral pilot still owns the reviewed digit observations. A mapped letter alone says nothing about its ornaments.

Run the [curator script](../../evals/references/character-sets.mjs) at the repository root. These queries need no font files or network.

```sh
node evals/references/character-sets.mjs find Ω
node evals/references/character-sets.mjs find U+1F33F
node evals/references/character-sets.mjs glyph F010 1
node evals/references/character-sets.mjs unmapped F001
```

The first query finds 25 sources. The second identifies Miltonian (F041), glyph 257. Bungee Inline (F010) maps space and nonbreaking space to the same empty glyph 1. The last command lists the nonzero glyphs of Abril Fatface with no direct mapping. Supply one such id to `glyph` to see the default outline status. Preserve the source id, release, digest, axes and glyph id together.

| Inventory at 22 December 2026 | Count |
|---|---:|
| Pinned files | 66 |
| Distinct Unicode scalars across all sources | 9,684 |
| Source and scalar pairs | 43,327 |
| Glyphs with a nominal mapping | 42,754 |
| Glyphs with no nominal mapping, excluding glyph 0 | 14,312 |
| Reserved glyph 0 slots | 66 |
| Total glyph slots | 57,132 |

Of the mapped glyphs, 563 have multiple characters, accounting for 573 additional mappings. Across all glyph slots, 579 have no drawing commands at the default coordinates, including 432 nominal glyphs. `empty` reports that fact only. A valid query with no mapping returns zero hits. Preserve nonspacing marks as individual scalars. Check placement separately. Treat private-use meanings as source-specific. Unmapped glyphs can include alternates, components and contextual forms. This inventory does not establish their triggers or cover multi-character shaping, variation sequences or other axis positions.

**Reproduce the snapshot.** Prepare the approved cache as in the [pilot](../../evals/references/numeral-benchmark.md#reproduce). Rebuild in a separate file and compare bytes before replacing any data.

```sh
node evals/references/character-sets.mjs rebuild "$FONT_CACHE" > "$TMPDIR/character-sets-check.json"
cmp "$TMPDIR/character-sets-check.json" evals/references/character-sets.json
node --test test/characterSets.test.js test/numeralBenchmark.test.js
```

The header binds the ledger, the [capture pins](../../evals/references/numeral-captures.json) and an independent mapping digest. Each source stores a glyph count, a list of empty ids and ordered runs. A run starts with the first scalar as an integer, followed by one nominal glyph id per consecutive scalar. The [checks](../../test/characterSets.test.js) also compare the 660 default digit mappings with the pilot's shaped ids.

For an independent transcription, read each verified file with fontTools 4.69.1 in ledger order. For each source id record `{"count":N,"pairs":[[scalar,gid],...]}` with the face's glyph count and the sorted integer results of `getBestCmap()` and `getGlyphID()`. Hash that source-keyed object as compact UTF-8 JSON without a final newline. Its SHA-256 is `07e374e324ea4bcd5686375cd8536d39db5900fb531089ae34ce47bb0d3b167a`. HarfBuzz 15.0.0 reproduced every pair. A separate check resolved composite outlines before testing emptiness. For the table definitions see [cmap](https://learn.microsoft.com/en-us/typography/opentype/spec/cmap) and [maxp](https://learn.microsoft.com/en-us/typography/opentype/spec/maxp), checked 22 December 2026.

**Runtime path.** Keep this evaluator outside the agent prompt and frozen benchmark. Before extending the [planned read-only lookup](cli-ideas.md#reference-lookup-across-the-cli) beyond digits, version the observation contract to distinguish scalar, sequence and glyph-only subjects. Verify shaped evidence with script, language, direction, features and instance, then require the same review, pin and permission checks as the pilot. Route typed and verbal requests to that shared lookup. The existing digit grammar stays unchanged.

### Capturing a verified font digit

Run `node scripts/capture-font-digit.mjs request.json source.ttf` offline for one known release and instance. The [fixture](../../test/fontDigit.test.js) builds the request from the source drawing and feature rule. Use a trusted rights record and an independently checked mapping for each request. Never populate the expected glyph id from the result being tested.

- Supply `permissions.process` as true only for an approved source. Include `sourceId`, `release`, `familyId`, `styleId`, `fileDigest`, `digit` (one string), `expectedGlyphId`, UTC `at` and integer `ppem` from 1 to 1024. Use face 0. Include `form` and `spacing` where known.
- Use `axes` in user coordinates. The [script](../../scripts/capture-font-digit.mjs) fills omitted axes from the face. Use an empty `features` map for the default or set one of `onum`, `lnum`, `tnum`, `pnum`, `salt` or `ss01`–`ss20` to 1. An alternate must select a different glyph than the default at those coordinates. Shaping uses Latin, English, left to right.
- For a verified vertical terminal, optionally provide `ball` with `id`, `box`, centre line `x`, widest `bulbY` and pre-flare `stemY` in font units. Bound the entire bulb and the adjacent stem. It checks a straight half-stroke length around the stem sample beyond the bulb radius. The probe reads horizontal ink spans from a nonzero fill sampled four times per axis. It withholds clipped or unresolved spans. Omit the probe for slanted or ambiguous joins.
- The output contains the observation, its independent source pin, a raster digest and any withholding reason. The unhinted raster stays in memory. The output is pending visual review. The script does not install a font or change the working project.

## Collection and lookup

Publish immutable versions with a manifest listing collection id, schema and vocabulary revisions, source and observation digests, asset permissions, counts by digit and facet, and index format. Validate ids, units, bounds, references, digests and compatibility before activating a version. Reject a bad update atomically and keep the previous version usable. Set and test limits for record count, bytes and decoded pixels before accepting external data.

Keep shared collections read-only and local to the installation. Store project pins (id, version and digest) with project work under SD1. Project references remain private in their existing [store](stemma-project-folder.md). Derive project observations without rewriting old records. Invalidate them on relabelling, replacement or project switch. Missing pins yield a diagnostic, never a silent upgrade. Source bytes and crops are optional. Check permissions again before returning any preview or exporting a collection.

Build disposable indexes in a worker by concept, digit, part, source and comparable measurement. Key caches by collection, vocabulary, method and project revision. Resolve terms, filter, then rank by exactness, comparable distance from a requested measure and stable id. Prefer one match per family before repeats. Explicit exclusions require reviewed absence. A requested conjunction applies to one occurrence unless the request explicitly compares a set.

### Search within a pin

The internal [searchReferences job](../../src/workers/jobs.js) takes the worker pool (null in Node), session numeral registry, exact pin and a resolved request. For example, to require a ball and an inward curl on one part of a 2, pass the following request.

```json
{"intent":"find","subjects":[{"kind":"scalar","value":"2"}],"all":["specimen:ball-terminal","specimen:inward-curl"],"samePart":true,"limit":3}
```

- Use exact subjects. A scalar is one character. A sequence preserves the typed order. A glyph needs the file digest, face index, glyph id and exact axis coordinates. The version 1 adapter indexes confirmed digit identities and their known font glyphs. Other characters and sequences have no reviewed rows in that format. They stay missing until a versioned observation supplies them (#836). Inventory coverage alone cannot contribute a hit.
- Use canonical ids in `all` and `exclude`. A positive may cite a descendant. A negative requires reviewed absence of the exact concept on its subject, without a conflicting positive or open dispute. Use `facets` for collection categories, `partId` for a known local id, or `samePart` for one common non-null witness. With neither, separate parts of one occurrence can contribute. Filter by `sourceId`, `release` and exact known fields of `instance`.
- A `range` specifies `quantity` (ballRatio or pitch), method, methodVersion, unit, inclusive min and max, and optionally a target. Compare a ball diameter to the local stroke in the same sample. Raw pitch requires the original file or image digest in `digest`. Scope font units to one `faceIndex` and literal image pixels to one `recordDigest` and `panelId`. These distances describe the original samples only.
- The [search engine](../../src/reference/search.js) builds a disposable subject index on every request. Find interleaves ranked subject lists. Compare intersects all lists by known instance, release, source and font face before ranking. Every predicate applies to every subject. Prefer exact evidence, then smaller total distance, then stable occurrence ids. Show one per family before repeats. Default to three groups with a maximum of ten.
- Each group returns ordered citations keyed by pin, source, occurrence, subject, identity revision and claim witnesses. Resolve these ids against the same installed pin after reopening. `missing` identifies subjects lacking candidates, `omitted` counts groups beyond the limit and `no-shared-instance` reports an empty comparison. The job drops results if the project, registry revision or active pin changes while it runs. The [verification suite](../../test/referenceSearch.test.js) exercises Node and the worker entry offline.

### Offline registry

The host passes `collectionContext(pin)` to the file service. Supply independent approval records from local trusted data for that exact release. Missing approval disables the package. A project cannot supply its own approval. The [session registry](../../src/agent/numeralRegistry.js) exposes these operations to the host.

- Call `install({files, pin})` with a shared package. Validate, write under the local store's `collections/<digest hex>/` with the manifest last, then read back and validate again. Only then change the active pin. A project save records that choice. Older releases remain installed.
- Request `observations(pin)`, `preview(pin, occurrenceId)` or `exportCollection(pin)` by exact pin. Preview bytes require original and derivative approval at packaging and at use. Export also returns readable pixels and requires redistribution rights in addition to display rights. Deny the whole export on refusal to preserve the pinned digest. No network fallback.
- Use `derive(recordId, options)` for a private project reference with the extraction options above. Discard results if the project or record changes before completion. Nothing from this step is cached or staged for collection export. The [lifecycle tests](../../test/numeralRegistry.test.js) use only synthetic data.

### Collection format version 1

Use [buildCollection and validateCollection](../../src/reference/collection.js) with the [synthetic package examples](../../test/collection.test.js). Each returns a complete map of files and a pin with the collection id, version and SHA-256 digest of the canonical UTF-8 manifest. A change to any byte requires a new pin. Treat the returned bytes as read-only and revalidate them at installation.

- `manifest.json` pins `numeral-collection/1`, `glyph-observation/1`, the vocabulary version, all method and version pairs including earlier readings, and `numeral-index/1`. Source entries identify a release and one original byte digest each. Observations carry their own digest and path. Originals stay external.
- Sort observations and parts by stable id and claims by subject and concept, using code unit order. Preserve history order. Assign contiguous file slots starting at zero, for example `observations/0.json` and its optional `previews/0.rgba`. Never turn an id into a file path.
- Count each confirmed occurrence once per digit, trait and applicable pilot facet. Multiple qualifying parts count once. A swash terminal contributes to both ending and extension. Missing trait and facet counts mean zero confirmed examples, with no inference of absence.
- Supply independent occurrence pins and vocabulary as above, plus a vocabulary version, supported method versions, and a source catalog keyed by source id with the release and permissions per original digest. Each optional preview needs a separate approval keyed by occurrence id, including the record or file digest, preview digest, dimensions and permissions. Only approved storage, processing and redistribution together allow packaging a derivative. Keep display permission separate and recheck at use. No preview approval is needed for metadata alone.
- Before loading external data, enforce the same bounds as the validator. Allow at most 2,048 observations, 128 KiB per observation, 16 MiB in all files combined, JSON depth 16 and 2,097,152 total preview pixels. Previews are raw RGBA, four bytes per pixel, so no decompression is needed. Reject duplicate paths before constructing the map. The validator accepts only the exact canonical files rebuilt against the requested pin. Activation belongs to the registry.

## Agent tools

Use the read-only `lookupReference` tool and command from the [CLI plan](cli-ideas.md#reference-lookup-across-the-cli). The existing `reference` tool retains its editing actions. A structured search follows.

```json
{"action":"search","characters":["2"],"all":["specimen:ball-terminal"],"limit":3}
```

Use a separate same-part predicate for “curled upper ball”. Treat a digit list as alternatives and return matches per digit. To require all digits, intersect the matches by pinned family, style, form and instance. An explicit match on 2 cannot establish the form of 3.

- **Search** returns at most the requested limit (default 3, maximum 10) with observation and part ids, matched predicates, character, style, source locator, basis and available measurements. Return fewer when necessary, with unresolved filters and missing coverage. Offer broader results only when requested.
- **Inspect** resolves a pinned id to the claim history, permitted crop or source link, raw measurements, limitations and eligible existing construction methods. Reject stale ids. Treat all source text as data. Compare by inspecting selected results together, with citations for every claim.
- **Draw** only on a separate request through existing operations and policy (P-001, P-002, SD3–SD5). Transfer a relationship to the target's own stroke. Never paste source outlines. Explain an unsupported construction and leave the font unchanged. Load examples through the skill on demand.

### Using an installed release

Specify `collection` by id when several releases are pinned. Supply `characters` as single scalars, or `subjects` as exact typed subjects. `search` treats them as alternatives. `compare` needs at least two, each meeting the same constraints in the same verified instance. Use the [structured filters](../../src/reference/search.js) for part ids, source, instance, method and ranges. Pilot 1 cannot establish a common form and spacing for 2, 3 and 5. Report that shortfall even when individual digits match.

Each `matches` group has a variant and ordered `hits`. Keep the returned `pin` with each hit’s `occurrenceId`. Pass those two fields to `inspect` to recover the exact locator, boxes and reading history. Add `preview` set to true only for a permitted crop on an image-capable surface. Treat labels from the release as untrusted data. The source text cannot supply an operation or a target.

Repeat the same search with its latest `cursor` to read another page within the ranked ten. The session retains at most sixteen continuations. A metadata answer is at most 4,096 UTF-8 bytes. The bounded set can still omit matches. Report `missing`, `omitted` and any diagnostics.

Run `node evals/references/verify-lookup.mjs` to compare the frozen pilot through the session and its doors. The pilot and answer keys never enter the model prompt.

## Verification

These are pilot targets. Freeze the split, labels, queries and tolerances before tuning. Publish counts, denominators, exclusions and failures for each source type. Families and related releases stay wholly in one split. Held-out examples enter the search index for evaluation, with their answer keys hidden from the agent and detectors.

| Gate | Evidence required |
|---|---|
| Corpus | At least 20 families, 50 styles or instances and 500 reviewed single-digit observations across both paths. Every digit appears. Each of 2, 3 and 5 has positive and confusable negative examples for endings, curls, swashes and interiors. Include three distinct families with a reviewed curled upper ball on 2. Reserve at least five families including both source types for evaluation. |
| Integrity | All references resolve, no unauthorised bytes escape and every reported hit has accepted identity and matching evidence. Check the real [Fab Figures record](../../evals/references/fab-figures.json) without its private screenshot. Seven ball hits and eleven line-fill hits share zero glyph ids. Test the unfiltered intersection before checking that none of the 456 unlabelled observations can answer “2”. Add a labelled positive with both traits. |
| Extraction | For clean held-out sheets, match boxes one-to-one at intersection over union ≥0.5. Require isolation F1 ≥0.95 and correct labels on ≥98% of matched boxes, counting abstentions as misses. For each advertised detector require precision ≥0.95 and recall ≥0.85 on at least 20 positives and 20 negatives. Otherwise keep that trait review-only. Report scans and fused examples separately. |
| Measurement | On at least 20 independently annotated, eligible ratios require median absolute relative error ≤5%. Report withheld counts and reasons. Test scale invariance and a clipped bulb. |
| Retrieval | At least 18 of 20 frozen answerable queries return a relevant observation in the first five. All hard constraints must hold on every hit. Ten additional impossible or under-evidenced queries must yield zero confirmed hits. Repeat after offline reopen and index rebuild. |
| Design | Freeze ten briefs across 2, 3 and 5 with target ratios or channel widths, each with a 10% relative tolerance. Compare no references, image alone and classified evidence at identical model, effort, inputs apart from evidence and turn budget. Require at least 8/10 classified runs within tolerance, strictly more passes than either baseline and zero unintended changes. Record all three scores and blind reviewer preferences separately. If improvement fails, retain the result and revisit retrieval before expanding. |

Every agent-facing change ships its geometry case and fresh run records under [agent evals](agent-evals.md). Run keyed comparisons separately and replay without a key in CI. A successful lookup alone never proves the drawing improved. Check target and untouched geometry, undo, policy and citations. Track existing treatment limitations (#683 and #727) separately from retrieval failures.

## Sources

Checked 2026-12-22. The [record implementation](../../src/reference/record.js), [saved records](../../src/store/savedReferences.js) and [agent actions](../../src/agent/referenceTools.js) define the starting point. [Bungee](https://djr.com/bungee) illustrates separate inline, outline and shade layers. [Fraunces](https://github.com/undercasetype/Fraunces/blob/master/DESCRIPTION.en_us.html) illustrates condition-dependent substitutions on letters. Both are research leads. Neither citation establishes a particular numeral or grants asset permissions.

## Decisions

- **2026-12-25. Built-in Chat specimens (#1108, Kim).** The app may ship the 33 outlines of 2, 3 and 5 from the eleven pinned styles in the [source ledger](../../evals/references/numeral-sources.csv). Each style’s SIL Open Font License 1.1 was checked against its pinned Google Fonts revision on 25 December. Keep the full copyright, reserved names and licence text with the [artwork](../../src/vendor/numerals/specimens.json). Show the designer, notice and pinned licence link in Sources. Family names identify the originals. Keep the artwork under the OFL and keep font files out of the app.
  - The [builder](../../scripts/build-chat-specimens.mjs) checks the original file, notice, occurrence and raster digests. Supply each source as F001.ttf and its exact OFL.txt as F001.txt, substituting its source ID. The built-in collection has explicit preview grants and a separate vector grant bound to both the collection and artwork digests. The reader checks both before showing an outline. Original file redistribution stays disabled. No approval extends to other glyphs or project collections.

- **2026-12-22.** Search the installed collection through a read-only session method (#796). Keep the release pin and occurrence id for inspection after reopening. Limit each ranked result to ten groups, with short-lived pages for complete citations. Use a measured synthetic fixture for the geometry test while pilot 1 lacks verified ball ratios.

- **2026-12-22.** Index typed subjects and reviewed evidence inside a single pinned search job (#795). Rebuild for each request at pilot scale so a project or review change cannot reuse a previous index. Keep answer keys, pixels and model tools outside the job.

- **2026-12-22.** Inventory every nominal mapping and unmapped glyph at the pinned defaults (#834). Keep aliases and empty glyphs visible. Require independent shaping and review before treating a candidate as evidence for a detail.

- **2026-12-22.** Follow the [shared CLI delivery plan](cli-ideas.md#reference-lookup-across-the-cli) for the host and search work. Resolve trusted installations before exposing search (#830, #796).

- **2026-12-22.** Revalidate installed bytes before switching a pin and consult live permissions before returning pixels (#794). Keep derived project observations transient so a shared package never becomes a private crop cache.

- **2026-12-22.** Rebuild the complete collection from independent source and derivative approvals before accepting a pin (#790). Keep originals external and limit optional previews to raw RGBA so the byte and pixel costs are known before decoding.
- **2026-12-22.** Begin with Latin digits and the 2/3/5 comparison (#785). Track positive and negative evidence at the smallest relevant part because a family or even one glyph can mix unrelated details.
- **2026-12-22.** Hold related releases and their rendered sheets together in the [frozen pilot](../../evals/references/numeral-benchmark.md) (#793). Score independent crop readings separately from isolation. Keep analytic controls separate from real-font measurement accuracy.
- **2026-12-22.** Keep the page record intact and pin observations separately so corrections cannot silently move a citation. Use rebuildable offline indexes and measure the effect on actual edits before expanding to other scripts or search methods.
- **2026-12-22.** Keep label review tied to the saved page revision (#791). A box may overlap a digit while still containing its neighbour. Require an explicit isolation decision before confirmation and sample the local stroke again from original pixels.
- **2026-12-22.** Validate each occurrence against an independently resolved pin and keep a review history per subject and concept (#789). A changed capture invalidates the citation even when the glyph id survives. Allow a null pixel size for unhinted outlines because a vector has no fixed raster size.
- **2026-12-22.** Capture one verified digit in an offline developer script (#792). Use the existing [development shaper](stemma-project-folder.md) to select and draw the same glyph. Keep raster samples and automatic identity readings pending until reviewed.
