# English numeral phrases, edition 1

This is an evaluator for #819. All 64 observations, source descriptions, evidence readings
and review records were invented for these tests. The synthetic grants cover this fixture
only. There are no original font files, page images, private inputs or borrowed phrases
from a reference collection. The retrieval benchmark in #793 stays separate.

## Reproduce the audit

From the repository root run `node evals/references/phrase-benchmark.mjs`, then
`node --test test/phraseSuite.test.js`. Neither command requires a key or a network.
The audit checks the committed rows against the source catalog, reconstructs them from
the author ledger and builds a collection. It also checks each expected request against
the wire contract and each allowed confirmation against a separate exhaustive scan.
This tests the benchmark itself. It does not score any parser or production search.

- `fixture.mjs` defines independent synthetic slots, instance settings, versioned
  permissions and source digests. The inputs to `buildCollection` are the observations
  in `observations.jsonl`, that context, id `phrase-suite` and version `1`.
  `readings.mjs` records the geometry and judgment histories used to reproduce the rows.
- Give a mapper just the original phrase from `phrases.jsonl`. Each line contains an
  opaque join id and the unmodified string. Keep ids with the evaluator.
- Keep `split.jsonl`, `keys.jsonl`, the ledger and the scan outside the mapper and the
  installed package. Join by id only in the evaluator. Run development queries while
  tuning. Reserve the remainder for evaluation after freezing the candidate. The
  published fixtures rely on evaluator separation, not secrecy.
- A key contains the expected normalized request and the entire allowed set before
  paging, sorted by first occurrence id. Each inner group is ordered by requested
  digit. The witness triples are local part id or null, actual concept id, and
  current claim revision, in predicate order. The request supplies the desired
  concept and polarity. All confirmed identities in edition 1 are at revision 1.
  The benchmark checks only confirmed evidence. Pending controls must never enter
  the allowed set. In particular, a missing result is distinct from a clarification
  or an unsupported request, even when all three have empty lists.
- `pins.json` freezes the exact line files including final newlines, collection,
  source slots, canonical vocabulary files and the language and normalization
  sections of the grammar specification. Preserve this edition and its results.
  For any correction, publish a new version alongside it with fresh digests,
  a change rationale, affected case ids and a new evaluation. Use the original
  repository revision for historical replays against the pinned vocabulary.

## Authorship and adjudication, 2026-12-22

The Codex implementation session authored the synthetic records, 32 development
prompts and their expected readings. A fresh Codex session named holdout composed
16 prompts with expected normalized outcomes from the specification and vocabulary,
without access to development cases or the search results. Its assignment reserved
digits 6 through 9 for held-out examples. The implementation session inspected the
ledger by hand for the allowed sets of both splits before writing the direct scan.

| Group | Development | Held out |
| --- | ---: | ---: |
| Intent and senses | 6 | 2 |
| Composition | 5 | 3 |
| Position | 5 | 3 |
| Scope | 5 | 3 |
| Absence | 6 | 2 |
| Comparison | 5 | 3 |

A paraphrase cluster shares a normalized meaning including target digits and order.
The 43 clusters are disjoint across the split. The audit checks the normalized
meaning as well as the cluster id and normalized wording. These tests assess
rewording within the bounded grammar. They do not estimate real user traffic.

A third independent Codex session named inspection reviewed the phrases, ledger
and grammar before opening the answer keys. It agreed on 48 outcomes, 78 allowed
groups and 151 ordered witnesses. No semantic disagreements required a correction.
These are model reviews without human calibration. Diagnostic codes and choice
order are local conventions where the spec leaves them open. Use the keys verbatim
for this version, including original half-open UTF-16 spans for clarification.

The independent reviewer recovered A alone for an attached pair, B alone for an
upper ball and separate inward curl, both for “somewhere” and neither for lower
absence until a review explicitly establishes it. For curled-ball 2 the four
equally specific families rank A, C, D, E by id. Only E joins F and G in one
instance for 2, 3 and 5. C cannot join H and I because their axes or features
differ. Requiring specifically inward curls removes the three-digit match.
