// Sealed numeral phrases (#819). These checks audit the key before parser or worker evaluation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audit, checkSuite, loadSuite } from '../evals/references/phrase-benchmark.mjs';
import { observations } from '../evals/references/phrases-v1/readings.mjs';
import { digest, fixtureContext, vocab as edition } from '../evals/references/phrases-v1/fixture.mjs';
import { scan } from '../evals/references/phrases-v1/scan.mjs';
import { canonicalJSON } from '../src/core/digest.js';
import { buildCollection, checkObservations } from '../src/reference/index.js';
import { vocab } from '../src/vocab/index.js';

const frozen = await loadSuite();
const byText = (suite, phrase) => {
  const id = suite.phrases.find(p => p.phrase === phrase).id;
  return suite.keys.find(k => k.id === id);
};
const ask = (rows, text) => scan(rows, byText(frozen, text).request);
const matches = groups => groups.map(g => g.map(h => h.occurrence));

test('64 synthetic observations and 48 English cases rebuild to the sealed digests twice', async () => {
  const first = await audit();
  assert.deepEqual(first.counts, { observations: 64, phrases: 48, clusters: 43 });
  assert.deepEqual(await audit(), first);
  assert.deepEqual(frozen.observations, observations());
  assert.equal(frozen.keys.flatMap(k => k.allowed).length, 78);
  assert.equal(frozen.keys.flatMap(k => k.allowed.flatMap(group => group.flatMap(c => c.witnesses))).length, 151);
  for (const key of frozen.keys) assert.deepEqual(scan([...frozen.observations].reverse(), key.request), key.allowed, key.id);
});

test('the collection contains observations only and the mapper input has no keys or split labels', async () => {
  const input = { observations: observations(), id: 'phrase-suite', version: '1' };
  const pkg = await buildCollection(input, fixtureContext());
  const rebuilt = await buildCollection({ ...input, observations: observations().reverse() }, fixtureContext());
  assert.deepEqual(pkg, rebuilt);
  assert.equal(pkg.files.size, 65);
  for (const [name, bytes] of pkg.files) {
    assert.match(name, /^(manifest|observations\/\d+)\.json$/);
    assert.doesNotMatch(new TextDecoder().decode(bytes), /case-|cluster-|holdout|allowed|phrase"|keys"|split"|file:\/\/|\/Users\/|https?:/);
  }
  for (const item of frozen.phrases) {
    assert.deepEqual(Object.keys(item), ['id', 'phrase']);
    assert.match(item.id, /^case-[a-f0-9]{8}$/);
    assert.doesNotMatch(item.phrase, /[\\/:]|sha256|cluster-|holdout/i);
  }
});

test('the A and B contrast requires attachment, ordered witnesses and inspected absence', () => {
  const pair = observations().slice(0, 2);
  const both = 'Find a 2 with a ball terminal and an inward curl somewhere';
  const apart = 'Find 2 with an upper ball terminal and an inward curl on a different part';
  const lower = 'Find 2 with a lower ball terminal without an inward curl';
  const inward = 'Find a 2 with a ball terminal curling inward';
  assert.deepEqual(matches(ask(pair, inward)), [['A']]);
  assert.deepEqual(matches(ask(pair, apart)), [['B']]);
  assert.deepEqual(matches(ask(pair, both)), [['A'], ['B']]);
  assert.deepEqual(ask(pair, lower), []);
  const copy = structuredClone(pair[0].claims.find(c => c.partId === 'b'));
  copy.concept = 'specimen:inward-curl';
  copy.history[0].state = 'absent';
  pair[0].claims.push(copy);
  assert.deepEqual(checkObservations(pair, fixtureContext()), []);
  assert.deepEqual(matches(ask(pair, lower)), [['A']]);
});

test('the fourth eligible family for 2 is the only complete comparison before paging', () => {
  const rows = frozen.observations;
  assert.deepEqual(matches(ask(rows, 'Find a 2 with a curled ball')), [['A'], ['C'], ['D'], ['E']]);
  assert.deepEqual(matches(ask(rows, 'Compare 2 with 3 and 5 for a curled ball in the same instance')), [['E', 'F', 'G']]);
  assert.deepEqual(matches(ask(rows, 'Compare 5 with 3 and 2 for a curled ball terminal in the same instance')), [['G', 'F', 'E']]);
  assert.deepEqual(ask(rows, 'Compare 2 with 3 and 5 for a ball curling inward in the same instance'), []);
});

test('a cluster leak fails even if relabelled, and duplicate ids and misplaced evidence fail separately', () => {
  function reject(change, message) {
    const suite = structuredClone(frozen);
    change(suite);
    assert.throws(() => checkSuite(suite), message);
  }
  for (const rename of [false, true]) reject(({ split }) => {
    const row = split.find(r => split.some(other => r !== other && r.cluster === other.cluster));
    row.split = row.split === 'holdout' ? 'dev' : 'holdout';
    if (rename) row.cluster = 'renamed';
  }, /paraphrase crosses split/);
  reject(({ keys }) => { keys[0].id = keys[1].id; }, /duplicate key id/);
  reject(({ observations: rows }) => { rows[0].id = rows[1].id; }, /duplicates occurrence/);
  const first = suite => byText(suite, 'Find a 2 with a curled ball').allowed[0][0].witnesses;
  reject(s => { first(s)[0][0] = 'gone'; }, /dangling part/);
  reject(s => { first(s).reverse(); }, /evidence or witness order/);
  reject(s => { byText(s, '  Curl  ').request.span = [0, 4]; }, /clarification span/);
});

test('independent pins reject changed metadata and plausible but incorrect answer keys', async () => {
  const suite = structuredClone(frozen);
  const rows = suite.observations;
  rows[0].locator.glyphId++;
  assert.throws(() => checkSuite(suite), /differs from the pinned occurrence/);
  const other = structuredClone(frozen);
  byText(other, 'Inline').request.choices.reverse();
  await assert.rejects(audit(other), /keys digest changed/);
});

// Concepts whose meaning has changed on purpose since edition 1 while its keys still hold: { id: digest }, each
// with its date and reason in a comment. The digest is the one the test below prints, so a later change fails again.
const accepted = {
  // 25 December 2026: a scope note was added to each (how to tell it from its neighbours); every answer still holds.
  'specimen:ball-terminal': 'sha256:c55ef5947b4e6a32f0442cefa10e81fe84ab39a73208df6c5ed8e7595752c920',
  'specimen:observed-inline': 'sha256:84501a3c0a44c80f0d88e0e8dc8338dc851610589d1076a890544d94d20dd565',
  'treatment:inline': 'sha256:d323f1b3608b53fe8d4eee489268f58dcf9c29c46fea6633669eaef34fa9d71b',
};

test('the concepts edition 1 names still mean the same in the vocabulary of today', () => {
  const named = JSON.stringify([frozen.keys, frozen.observations]);
  const ids = [...edition.concepts.values()].map(c => c.uid).filter(id => named.includes('"' + id + '"'));
  assert.equal(ids.length, 8);
  // What decides a reading: the words, what each of them can mean, and the broader concepts. Not parameters or links.
  const meaning = (words, id) => {
    const c = words.get(id);
    return digest(canonicalJSON(c && { definition: c.definition, excludes: c.excludes, scopeNote: c.scopeNote,
      names: [c.prefLabel, ...c.altLabel, ...c.hiddenLabel].map(name => [name, words.senses(name)]),
      broader: [...words.concepts.values()].filter(b => words.isA(id, b.uid)).map(b => b.uid).sort() }));
  };
  const changed = ids.filter(id => ![meaning(edition, id), accepted[id]].includes(meaning(vocab, id)));
  assert.deepEqual(changed, [], 'Changed or gone in src/vocab/schemes since phrases-v1 was sealed: '
    + changed.map(id => `${id} (now ${meaning(vocab, id)})`).join(', ') + '. The edition itself still holds, so leave its files as they are. '
    + 'If the change was not meant, take it back. If it was, and a phrase now has another right answer, publish a new edition as '
    + 'phrases-v1/review.md says; if every answer still holds, add the id and its digest to `accepted` above, with the date and the reason.');
});
