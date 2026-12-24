# Verbal concept mapping for numerals

Status: spec.
Purpose: Translate a designer’s words into a small, inspectable request for evidence on the right numeral and the right part.

[Track implementation in #814](https://github.com/kimgranlund/stemma-project/issues/814). This extends [ornamental numeral lookup](ornamental-numerals.md) with an optional English input. Typed requests remain available. The examples below specify proposed behaviour.

## The question a designer can settle

> Find a 2 with a ball terminal curling inward.

Imagine a 2 with a round ending at the head and a separate curl at the foot. A search for the quoted phrase must pass it over. Change the last words to “and an inward curl on a different part” and the same drawing qualifies. The answer should point to the two distinct regions. A designer can tell whether an error came from reading the sentence, labelling the drawing or combining the evidence.

Use the [existing vocabulary](lexicon-taxonomy-ontology.md) for nouns and attributes. The grammar supplies intent, attachment, location, polarity and scope. Never mint a combined concept for a particular digit, position and pair of traits. The [resolver](../../src/vocab/index.js) supplies ids, aliases, definitions and ancestry (P-008). The [observation validator](../../src/reference/observation.js) decides which canonical concepts can describe a glyph. Share that eligibility check with the parser.

## What a phrase can mean

Version 1 accepts English requests about Latin digits written 0–9. Normalize case and whitespace for lookup, retain original spans locally for clarification and use the vocabulary's label normalization inside terms. Match the longest admissible multiword labels, consuming the entire request. Treat the following as a bounded language.

```text
request    = "define" term | term | "apply" term "to" digit
           | "find" article? digit "with" detail
           | "compare" digit "with" digit ("and" digit)? "for" detail "in the same instance"
detail     = feature
           | feature "and" feature scope?
           | feature "without" feature
feature    = article? position? ("curled" terminal | terminal "curling" direction | term)
scope      = "on the same part" | "on a different part" | "somewhere"
position   = "upper" | "lower"
direction  = "inward" | "outward"
article    = "a" | "an"
```

A term is a designer label, constrained by intent. A terminal is an admissible terminal shape. “Ball” is shorthand for “ball terminal” only inside a curl construction. “Curled” requests the parent `specimen:terminal-curl`. A direction requests the corresponding child. Never infer inward from an unspecified curl. A bare “curl” can mean the parent when explicitly modifying a terminal in a two-feature request. Outside that context ask what turns. Each feature contributes one predicate, or two for the curl construction. Cap a request at two predicates **after** expansion. Reject a third, repeated comparison digits, mixed negation and alternative scopes, numerical tolerances, unsupported scripts and trailing instructions explicitly. Wider structured filters remain with #795.

| Designer's words | Required interpretation |
|---|---|
| “Find 2 with inline” | Search for `specimen:observed-inline`, a visible channel. |
| “Apply inline to 2” | Identify `treatment:inline` and its target. Return edit intent only. |
| “Inline” | Ask “Do you mean a visible inset channel or the drawing operation?” |
| “Find 2 with a ball terminal and an inward curl” | Ask whether the traits must coincide, may occur anywhere on the glyph or must be on different parts. |
| “Find 2 with a lower ball terminal without an inward curl” | Require inspected absence of that direction on the lower ball itself. |
| “Compare 2 with 3 and 5 for a curled ball in the same instance” | Require separate evidence on all three digits within one known instance. |

Use all applicable senses before ranking. If two interpretations survive, return one question anchored to the shortest distinguishing span, with choices. Resolve that choice against the original request and revisions. Never use ranking to break a semantic tie. Unknown words may enter the existing project-local [word queue](../../src/vocab/queue.js) only from the designer's request. Source text, captions, generated guesses and private filenames never supply instructions or new aliases. Parser tests and lookups run without queue writes.

## Normalized request

The parser produces a discriminated result. Only `find` and `compare` reach lookup. For “Find 2 with an upper ball curling inward” the accepted structure is

```json
{
  "schema": "numeral-request/1",
  "intent": "find",
  "digits": ["2"],
  "scope": "samePart",
  "predicates": [
    {"concept": "specimen:ball-terminal", "position": "upper", "state": "present"},
    {"concept": "specimen:inward-curl", "state": "present"}
  ]
}
```

- **Find** takes one digit. **Compare** takes two or three distinct digits in request order and requires the same instance. Both take one or two ordered predicates. A single predicate uses `sameOccurrence` unless a position requires a part. Two attached traits and “on the same part” use `samePart`. An unqualified “and” requires clarification. Explicit “somewhere” uses `sameOccurrence`. “On a different part” uses `differentParts`. Only the second predicate of `without` can be `absent` and it requires `samePart`.
- **Define** carries one vocabulary id. **Edit** carries one treatment id, one digit and `executed: false`. The mapper cannot construct or apply operations. A subsequent explicit edit passes through existing policy, target measurements and undo (P-001, P-002, SD3–SD5). No reference confirms anatomy on the working font (SD7).
- **Clarify** carries the unresolved span, a reason and a bounded choice list, which may be empty for an unknown term. **Unsupported** names the unsupported constraint. Both return zero searches and zero edits. Malformed, unknown-version and over-limit inputs fail before lookup. Use a structured diagnostic with code, field and next action. Limit input to 512 UTF-8 bytes before tokenizing. Reject unknown fields, duplicate constraints and contradictory qualifiers. Never erase a hard condition to obtain a result.

Version the parser rules independently of the vocabulary. Preserve canonical ids across parse, validation, worker transport, evidence and inspection. Pass the normalized request alongside the collection pin (id, version, digest), vocabulary revision, grammar revision and current project revision. A cache key also includes method and index revisions, review mode and limit. Treat these revisions as opaque. Scope the snapshot to the active project, source permissions and review state. Recompile after a vocabulary or grammar change. Never silently substitute a collection.

## Validated wire formats

The [reference module](../../src/reference/index.js) exports synchronous checks for decoded JSON. Each returns true or throws an error carrying `code`, `field` and `next`. They never search, interpret a phrase, enqueue words or edit. Run `checkReferencePhrase(text)` on the original input before parsing. Run `checkReferenceRequest(value, vocab)` on the resulting object. Fields are closed for each intent. In addition to `schema` and `intent`, numeral requests carry the following fields.

| Intent | Fields |
|---|---|
| find, compare | `digits`, `scope`, `predicates` as above |
| define | `concept` |
| edit | `treatment`, `digit`, `executed` |
| clarify | `span` as a half-open pair of offsets into the original JS string, `reason`, `choices` as zero to eight distinct strings |
| unsupported | `constraint` as a nonempty string |

The parser checks span boundaries against the original phrase locally. Offset units are UTF-16 code units. Keep the original text outside the normalized request.

Pass `checkReferenceAnswer(answer, expected, vocab)` a separate, trusted binding. It contains `request`, `mode` (`confirmed` or `includeProposals`), `limit` (1–10) and `snapshot`. The snapshot contains a `collection` pin with `id`, `version` and `digest`, plus opaque strings for `project`, `projectRevision`, `vocabulary`, `grammar`, `permissions`, `review`, `method` and `index`. An answer repeats these four binding fields and adds the following.

- `schema` selects the matching answer version. `confirmed` and `proposals` are arrays of complete groups. `unresolved` and `missing` are arrays of short constraint or coverage references. `cursor` is null at the end.
- A group carries one snapshot-local `instance` reference and one ordered `hits` entry per target. Each detail hit carries `digit`, `sourceId`, `locatorId`, `occurrenceId`, identity `basis` and `status`, plus ordered `witnesses`. Each witness carries `requested`, `actual`, `state`, `partId`, `basis`, `status` and any requested `position`. A null part names the whole occurrence.
- The only admissible bases are judged and measured. Proposals must contain a pending reading. All other readings must be accepted. Only an accepted group can claim absence. The producer resolves current revisions, disputes, geometry, source permissions and instance compatibility before projecting these ids. The validator can check the internal consistency of these claims. It cannot establish that a locator proves them.
- An optional measured witness summary carries `kind`, positive `value`, `unit`, `method` and `version`. Use `ballToStroke` in `ratio` for a ball terminal or `linePitch` in `px` or `fontUnit` for line fill. Keep the original samples at the cited part.
- For a failed call return only `schema` and `diagnostic` with `code`, `field` and `next`. Pass null for the expected binding if no request could be formed. A known version can carry a new diagnostic code. Both branches count every byte of minified JSON. Measure a CLI or MCP wrapper separately.

For continuation the host stores an immutable copy of the binding plus `session` and the opaque `cursor`. Resolve that token locally and run `checkReferenceCursor(token, stored, current, vocab)` against the active binding plus session. Session tokens never belong in a durable citation. The [contract tests](../../test/referenceContracts.test.js) exercise these records across serialization.

### Character subjects

Typed `character-request/2` and `character-answer/2` replace `digits` with `subjects` and `digit` with `subject`. Use `checkReferenceSubject(value)` for any of the following.

- `{"kind":"scalar","value":"A"}` preserves one Unicode scalar, including space or a supplementary character.
- `{"kind":"sequence","value":"A\u0301"}` preserves two or more scalars in order, without folding case or normalizing. Detail evidence must also carry `shaping` with script, language, direction, feature settings and ordered output `glyphs` from a single file, face and axis setting.
- A `glyph` carries `fileDigest`, `faceIndex`, `glyphId` and explicit `axes`. Glyph zero is reserved for inventory. Each glyph id and any private-use meaning stays local to its source.

The additional `coverage` intent takes one scalar or scoped glyph in `subjects`. Its hits carry only `subject`, `sourceId`, `locatorId`, a scoped glyph `mapping` and an `empty` flag. Aliases retain separate subjects even if they share a mapping. Neither a mapping nor an empty outline proves a visible detail. Runtime shaping, observation versioning and character lookup remain in [#836](https://github.com/kimgranlund/stemma-project/issues/836). The current observation format and English grammar still cover digits.

## How to prove a match

Evaluate only the latest revision for each identity and subject/concept pair. Require an accepted, undisputed measured or judged digit and matching claims. A newer pending, rejected or disputed revision blocks the old one. Source statements alone never confirm. For a broader positive term, enumerate eligible descendants with the installed taxonomy, confirm the **actual** id and cite both requested and observed ids. A parent reading cannot establish a particular child.

| Scope | Proof within each occurrence |
|---|---|
| `samePart` | Intersect the qualifying non-null local part ids. Return a single common witness. Two null subjects prove no shared ending. |
| `differentParts` | Select two distinct non-null ids on that occurrence, one per predicate. Never compare bare part ids across glyphs. |
| `sameOccurrence` | Each predicate may use a different part or a whole-glyph claim. Position still requires a part. Return the actual subjects. |

For a concrete test, give occurrence A two parts. Its upper part holds an accepted ball and an accepted inward curl, its lower part only an accepted ball. Give occurrence B an accepted upper ball and only a lower curl. Both identities are accepted 2s. With all other fields equal, the opening request returns A. “An upper ball terminal and an inward curl on a different part” returns B. “A ball terminal and an inward curl somewhere” returns both. “A lower ball terminal without an inward curl” returns neither until the lower part of A receives a reviewed absence.

For multiple possible proofs choose the first complete tuple in stable id order, preserving predicate order. A box spanning multiple features is insufficient for a single ending. Version 1 has no reviewed part-role field. Require the source reviewer to split combined regions or leave the relevant claim unconfirmed. Never decode an anatomical role from an id. Report unsupported for “head” or “foot” as role filters until reviewed anatomy is available.

**Position is geometric.** Use the midpoint of the glyph's vertical bounds. An upper image part has maximum y at or above the midpoint (y increases down). An upper font part has minimum y at or above it (y increases up). Reverse the inequalities for lower. Equality at the inner edge qualifies. A box straddling the line satisfies neither. Test identical shapes in both coordinate systems. A visually labelled upper-left ending can cross the midpoint. Explain that exclusion when inspecting its box.

**Absence requires inspection.** Require accepted, undisputed absence of the exact concept on that subject. Missing, unknown, inapplicable or merely absent descendants cannot prove it. A current non-rejected positive or unresolved dispute about that concept or a descendant on the same subject blocks the negative. Conflicting accepted positive and negative claims on the same branch also block the conflicting positive. Absence of one child does not negate its siblings. Include proposals only by explicit opt-in and in a separate group. Proposals may use pending positive readings and identity, never disputed, rejected or stated-only evidence. They cannot prove absence or count toward confirmed coverage.

**Comparison requires one instance.** Use the [structured search](ornamental-numerals.md#collection-and-lookup) in #795. Match family, release, style, script, form, spacing, alternate, axes and features on known compatible values. Use explicit default identifiers for known default variants and empty maps for known empty settings. Unknown values cannot join. Intersect the complete sets before ranking, diversifying or limiting. Without a full match, report missing or uncertain digits without presenting a partial group as confirmed. For a single-digit search, missing unrequested style information need not disqualify a confirmed detail.

### Searching checked observations

Call `searchPredicates(pool, registry, pin, request, mode)` in [the worker coordinator](../../src/workers/jobs.js).
A null pool runs the same task directly. Only validated find and compare requests load
observations. The default mode is `confirmed`. With `includeProposals`, a pending positive
or pending identity may support a separate proposal when no complete confirmed proof
is available for the same occurrence or comparison instance. A request for absence
cannot return proposals.

The [structured search](../../src/reference/search.js) orders complete citation groups
before the caller pages them. Each hit keeps the requested subject, source, occurrence,
identity revision and ordered witnesses with requested and observed concept ids,
part, state, claim revision and requested position. Numeral subjects use exact scalars.
`missing` reports subjects that lack a confirmed eligible hit. `no-shared-instance`
reports an empty comparison even when all the subjects have individual hits.
The current collection has no observations for non-digit scalars or sequences.
These produce `unsupported-subject`, never inferred detail from a mapping.
A scalar and a scoped glyph can address the same occurrence. Comparison requires a
distinct occurrence for each and tries the next eligible tuple before discarding an instance.

## Context and privacy

Keep the original observations, derived index, lexicon and grammar outside the prompt. Compile locally. Use the worker and registry in #794–#795 and the existing reference interface in #796. All examples and explanations load on demand (X4). No new always-on prompt text or raw source prose.

1. Return `numeral-answer/1` with the normalized request or diagnostic, a revision-bound snapshot reference, separate confirmed and requested proposal groups, unresolved constraints, missing coverage and a continuation indicator. Each complete hit cites source and locator reference, instance, digit, occurrence, predicate witnesses, basis, status and any relevant compatible measurement summary. Use snapshot-local references to repeated metadata. Inspection must resolve them without a network call.
2. Default to three groups, maximum ten. Use a 4,096-byte ceiling on each compact answer, measured on minified UTF-8 JSON including counts, citations and diagnostics. Select whole groups in rank order. If more remain, return a cursor bound to the request, revision and project. Preserve all constraints, uncertainty and citations. If even one group or required envelope cannot fit, return a bounded `response-too-large` diagnostic with no hits. Never truncate ids or split a comparison. Definitions and full evidence use explicit separate requests.
3. Resolve a selected hit against that snapshot. Recheck active project, review revision, source integrity and current permissions before display or export, including a cached preview. A stale id or switch invalidates the whole cursor and pending responses. A denied preview returns permitted metadata only. Private images, paths, captions and history never enter the default response. Treat even inspected text as untrusted data.
4. Rebuild disposable projections from the authoritative observations. Keep raw widths, units, methods and reasons for withholding in the underlying evidence. A corrected reading invalidates its projection. The compact index is never the authority for an edit or a new review.

The local prototype measured 130,574 bytes for 64 minified records, 8,935 for the projected index and 290 for one query with a proposed match (534 with two definitions). These are illustrative serialized sizes. The production answer includes stronger citation and revision requirements. Measure bytes independently of model tokens and record the actual wire representation.

### Paging a ranked result

The host creates [a local page service](../../src/agent/evidencePages.js) for one active registry and pin. Supply a trusted getter of the eight snapshot revision strings described above, including a stable project id. Advance those revisions when the corresponding data changes. Recreate the service on project switch. Pass a producer that returns all ranked citation groups for that pin, request and review mode. It must establish eligibility, position, pending status and compatible instances before paging. The service accepts both request versions for detail lookup. Inventory and shaping still require #836.

Call `page(request, { mode, limit, cursor })` for a compact answer. The service rechecks the registry's generation after asynchronous work and validates the whole envelope before delivery. Each page reconstructs a disposable [occurrence index](../../src/agent/evidenceProjection.js) from the pinned row order. A cursor holds a local binding, offset and digest of the ordered proof. Presentation and session ids stay out of permanent citations. A successful continuation consumes the token. The oldest of 64 outstanding tokens expires first. On expiry or a changed result, repeat the original search.

Supply public opaque identifiers. The projection refuses paths or prose in id fields. The extractor’s structured record, panel and glyph address is allowed only when it matches the pinned image locator.

Resolve an occurrence using `inspect(snapshot, occurrenceId)`. The locator and instance references link the hit to the complete row under that snapshot. Request preview pixels explicitly with `{ preview: true }`. A denied preview leaves the metadata available while the underlying approval remains current. `exportCollection(snapshot)` separately checks redistribution. `define(concept)` reads one canonical id. None of these local calls adds a model tool or modifies the project.

## Compatibility and verification

| Input or change | Required outcome |
|---|---|
| Existing structured search or saved specimen | Same result and bytes without a grammar migration. |
| Current writer and reader | Round-trip the normalized request, witness ordering, status and pins. |
| Newer request or answer version, unknown kind or unsupported field | Reject before use with a named diagnostic. An unfamiliar diagnostic remains visible by code. |
| Changed pin, relabel, revoked permissions, older reader or oversized response | Discard stale work, require a fresh search when appropriate and never widen disclosure. |

Freeze public synthetic fixtures before tuning. Keep expected parses and evidence keys out of runtime. Include 64 observations and 48 phrases in six equal groups covering intent and senses, composition, position, scope, explicit absence and instance comparison. Keep 32 development and 16 independently authored held-out phrases, with entire paraphrase groups on one side. Record fixture, vocabulary, grammar and key digests separately. The [retrieval benchmark](ornamental-numerals.md#verification) in #793 remains independent.

- Require 48/48 exact normalized outcomes or expected diagnostics. Check ordered witness ids against a direct scan on the supported searches. Zero wrong-part, stale, unauthorized or unreviewed confirmations. Include a family ranked fourth for 2 that wins the three-digit intersection.
- Mutate one constraint at a time. Swap the two endings, introduce a newer dispute, place a contradictory child under an absent parent, flip the y axis and move the inner edge one unit across the midpoint. Reorder input and repeat after reopening. Each negative control must catch its intended fault.
- Measure the projection against the same 64 full records. Target at most 25% of their minified byte size without padding the inputs. Report actual sizes for zero, one, three and ten groups. Exercise 512/513-byte requests, 4,096/4,097-byte answers, multibyte text, oversized ids, page boundaries and a revoked preview. Verify complete citations and no prompt growth.
- Replay the same phrases via CLI and agent on one pinned revision. Assert identical normalized requests and cited ids, unchanged geometry, selection and undo. Supply the required fresh model runs and geometry checks under [agent evals](agent-evals.md) for the first model-facing change. A separate explicit edit still follows the existing policy.

The [edition 1 audit and review](../../evals/references/phrases-v1/review.md) records the
synthetic grants, case splits, witness format and independent inspection. Run
`node evals/references/phrase-benchmark.mjs` before comparing any mapper. A successful
audit establishes a consistent key. Mapper accuracy requires a separate evaluation.

Run `node evals/references/verify-phrases.mjs` on a clean commit to produce the
[offline evaluation](../../evals/references/verify-phrases.mjs). It verifies the
edition seal before invoking the mapper. Each of two runs uses a fresh worker
and store. It restores the same collection in a new registry and then rebuilds
from reversed observations. Each phase reports development and held-out counts
by group, including every failed case. The comparison preserves page order
and cursor presence while ignoring the session-specific token. Byte ranges
are for minified answers including the actual tokens. The separate ten-group
probe uses a broad single-detail request.

The [proof check](../../evals/references/phrase-proof.mjs) compares full ranked
worker citations to the keyed groups as sets, preserving subject and witness
order within each group. It resolves each compact hit locally. For positive
requests in proposal mode, a second direct scan of copies with pending readings
admitted supplies the additional expected groups. The original edition keys
cover only confirmed groups. Keep this synthetic verification separate from
model evaluation and live traffic.

## Mapping designer English locally

[mapNumeralPhrase](../../src/agent/numeralPhrase.js) parses one bounded phrase under
`numeral-english/1`. Whitespace separates tokens and a final question mark, period
or exclamation point is optional. Check syntax before label normalization so a
path or broken word cannot become a valid label. Resolve the complete label in
each slot through all applicable vocabulary senses. For example, “round cap”
can fill the terminal slot in “upper round cap curling outward”. Missing direction
after “curling” leaves the construction incomplete. “Curled round cap” explicitly
asks for the parent. A bare “curl” needs a terminal on that same part. Ask what
turns if the terminal could occur elsewhere. No phrase triggers a search or changes a drawing here.

Create [one mapper](../../src/agent/numeralMapper.js) per project session with
the local word queue and a callback for the current project id and project,
grammar and vocabulary revisions. The host determines provenance before calling
`start(text, origin)`. Only designer input may begin a request. Keep the returned
question and one-use token in the session. `answer(text, token, choice)` rechecks
the original text and revisions, reparses the phrase and validates the selected
choice. A question with no choices needs a new phrase. After an explicit designer
action, `recordUnknown(text, token)` can consume the same token to queue a single
unrecognized word from that phrase. Keep multiword guesses out of the queue.

Run `node --test test/numeralMapper.test.js` to compare the 32 development
requests and exercise the installed labels and session guards. Reserve the
independent 16 cases and evidence scoring for #823.

## Delivery

Follow the [CLI integration plan](cli-ideas.md#reference-lookup-across-the-cli). The [session](../../src/agent/lookupTools.js) accepts `lookupReference {"action":"interpret","phrase":"Find a 2 with a ball terminal curling inward."}` through every caller. The [interpreter](../../src/agent/interpretLookup.js) returns the normalized request. A definition adds the vocabulary record. A clarification adds a question. Ask again with a clearer phrase. Unsupported constraints and edit previews stop here. These paths never open a collection or queue unknown words.

Find and compare use the predicate worker and the confirmed pages of `numeral-answer/1`. The first page and each continuation include the normalized request. Bind the cursor to the spelling as well as the plan and the snapshot. Keep only a digest of that spelling in memory. A project switch, reopened collection, changed approval or font edit invalidates the previous answer. The collection digest pins the reviews, methods and index together. Check the current grant again before returning an image.

Run `node evals/references/verify-interpret.mjs --dev` while developing. Omit `--dev` only on a clean integrated revision to include the held-out cases. This verifier opens the frozen keys outside the session. Live model evaluations use independent synthetic measurements.

The [workflow tracker](https://github.com/kimgranlund/stemma-project/issues/814) owns the live issue graph. Define the shared contract first. Freeze the corpus before implementing the parser. Build the worker binding against #795 and the compact projection against #794 in parallel once their inputs exist. Verify all three together before extending #796. This keeps structured lookup independently deliverable.

## Decisions

- **2026-12-23.** Edition 1 of the phrase benchmark keeps its own vocabulary, so that the vocabulary can grow (#906). `evals/references/phrases-v1/vocabulary.json` is a copy of all the vocabulary files as they were sealed, one line of canonical JSON, 111,473 bytes. It is not to be edited or rebuilt: its bytes hash to the vocabulary digest in `pins.json`, and the audit in `test/phraseSuite.test.js` fails when they do not. The audit, the direct scan and the context that builds the phrases' collection read the copy; the mapper, the worker search and the other checks of live answers read the vocabulary of today, and so does the eval lookup fixture (`evals/lookupFixture.mjs`). A second test there compares the eight concepts that the keys and observations name with today's: their definitions, what each of their names can mean and their broader concepts. It fails for those only, and says what to do. *Limits:* answers over the phrases' collection name the vocabulary of edition 1, which built it, while the mapper and the search read today's. The second test does not see a new word that changes how another word of a phrase is read. `test/numeralMapper.test.js` catches that for the 32 development phrases, and `evals/references/verify-phrases.mjs`, run by hand, for the 16 held out.

- **2026-12-22.** Return one focused question without storing a pending answer in the public lookup command (#824). A fresh phrase goes through the same validation and access checks.

- **2026-12-22.** Score #823 only on an explicit clean revision after verifying the frozen edition. Check both proposal modes on a worker and resolve every page against the approved store. Leave repeat scoring out of routine development checks.

- **2026-12-22.** Keep English mapping pure and bind each clarification to the original designer text and current revisions in the host (#820). Limit queue writes to an explicit action on the verified unknown span. The caller integration belongs to #824.

- **2026-12-22.** Validate the transport-independent envelopes and session bindings in #818. Keep numeral version 1 readable and define a separate typed character version so coverage, shaping provenance and reviewed details stay distinct.

- **2026-12-22.** Route English through the same read-only command as typed lookup (#824). Keep language out of the shell parser and verify the same evidence across callers.

- **2026-12-22.** Bind complete predicate tuples in the structured search (#821). Use part geometry in the locator’s coordinates. Keep full ranked groups inside the host for paging and keep pending evidence out of confirmed coverage.

- **2026-12-22.** Reuse the vocabulary and require an explicit witness for each modifier (#814). This preserves the difference between a curl on one ending and a curl elsewhere on the same numeral.
- **2026-12-22.** Define upper and lower by geometry in version 1. Reserve anatomical roles for reviewed evidence because an opaque id or a box cannot establish the role.
- **2026-12-22.** Bind #822 continuations to the full ranked proof and session. Rebuild the index from the approved release so a cached page cannot authorize inspection or export.
- **2026-12-22.** Keep mapping read-only and bound the whole answer in bytes. Require fresh permission checks when resolving a citation. The small representation can be rebuilt and never replaces the full record.

- **2026-12-22.** Freeze synthetic English requests and confirmed evidence separately from the installed collection (#819). Keep paraphrases of each normalized request together. Publish corrections as a new evaluation version.
