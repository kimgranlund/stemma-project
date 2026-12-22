// English mapping in isolation (#820). No tools, worker, model or reference
// lookup. Only the 32 development records may be decoded here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { vocab } from '../src/vocab/index.js';
import { observable } from '../src/reference/index.js';
import { createWordQueue } from '../src/vocab/queue.js';
import { createNumeralMapper } from '../src/agent/numeralMapper.js';
import { mapNumeralPhrase as map, NUMERAL_GRAMMAR } from '../src/agent/numeralPhrase.js';

async function records(file, ids = null) {
  const url = new URL('../evals/references/phrases-v1/' + file + '.jsonl', import.meta.url);
  const rows = new Map();
  for await (const line of createInterface({ input: createReadStream(url) })) {
    if (ids && !ids.has(line.match(/^\{"id":"([^"]+)"/)?.[1])) continue;
    const row = JSON.parse(line);
    assert.equal(rows.has(row.id), false);
    rows.set(row.id, row);
  }
  return rows;
}

test('all development phrases match their frozen normalized requests or diagnostics', async () => {
  const split = await records('split');
  const ids = new Set([...split.values()].filter(r => r.split === 'dev').map(r => r.id));
  assert.equal(ids.size, 32);
  const phrases = await records('phrases', ids);
  const keys = await records('keys', ids);
  for (const id of ids) assert.deepEqual(map(phrases.get(id).phrase), keys.get(id).request, id);
});

test('complete aliases, case, punctuation and whitespace preserve the intended subject', () => {
  const req = map('  fInD\tAn 8\nwith An UPPER Round\tCAP curling OUTWARD? ');
  assert.deepEqual(req.predicates, [
    { concept: 'specimen:rounded-cap', position: 'upper', state: 'present' },
    { concept: 'specimen:outward-curl', state: 'present' },
  ]);
  assert.deepEqual(map('Find 8 with upper rounded-cap curling outward.'), req);
  assert.equal(map('define ball terminal!').concept, 'specimen:ball-terminal');
  assert.equal(map('apply inline stroke to 3').treatment, 'treatment:inline');
  assert.equal(map('find 3 with inline').predicates[0].concept, 'specimen:observed-inline');
  assert.equal(map('apply inline to 3').executed, false);
  assert.equal(map('apply ball terminal to 2').intent, 'unsupported');
  assert.deepEqual(map('define serif').choices, ['anatomy:serif-part', 'treatment:serif']);
  const input = '  Define \tSET   WIDTH?';
  const tie = map(input);
  assert.equal(input.slice(...tie.span), 'SET   WIDTH');
  assert.equal(tie.choices.length, 2);
});

test('every installed label survives in each applicable intent, including ties', () => {
  for (const c of vocab.concepts.values()) {
    for (const term of [c.prefLabel, ...c.altLabel, ...c.hiddenLabel]) {
      for (const phrase of [term, 'define ' + term]) {
        const definition = map(phrase);
        assert.ok(definition.concept === c.uid || definition.choices?.includes(c.uid), phrase);
      }
      if (observable(vocab, c.uid)) assert.equal(map('find 2 with ' + term).predicates[0].concept, c.uid, term);
      if (c.scheme === 'treatment') assert.equal(map('apply ' + term + ' to 2').treatment, c.uid, term);
    }
  }
});

test('direction removal, attachment and expansion precede scope resolution', () => {
  const start = 'Find 6 with ';
  assert.equal(map(start + 'ball curling inward').predicates[1].concept, 'specimen:inward-curl');
  assert.equal(map(start + 'ball curling').intent, 'unsupported');
  assert.equal(map(start + 'curled ball').predicates[1].concept, 'specimen:terminal-curl');
  assert.equal(map(start + 'ball').intent, 'clarify');
  assert.equal(map(start + 'curl').reason, 'attachment');
  assert.equal(map(start + 'inline and curl somewhere').reason, 'attachment');
  const paired = start + 'an upper ball terminal and terminal curl';
  assert.equal(map(paired + ' on the same part').scope, 'samePart');
  assert.equal(map(paired + ' on a different part').scope, 'differentParts');
  assert.equal(map(paired + ' somewhere').predicates[1].concept, 'specimen:terminal-curl');
  assert.equal(map(start + 'lower curl and ball terminal on the same part').predicates[0].position, 'lower');
  assert.equal(map(start + 'ball terminal without curl').predicates[1].state, 'absent');
  for (const suffix of ['', ' somewhere', ' on a different part']) {
    const phrase = start + 'upper ball terminal and lower curl' + suffix;
    const req = map(phrase);
    assert.equal(req.reason, 'attachment');
    assert.equal(phrase.slice(...req.span), 'curl');
  }
  assert.deepEqual(map(start + 'lower inline and upper serif').choices, ['sameOccurrence', 'differentParts']);
  assert.equal(map(start + 'curled ball and inline').constraint, 'predicate-limit');
  assert.equal(map(start + 'inward curl and inline and ball terminal').constraint, 'predicate-limit');
});

test('malformed input, mixed scripts, contradictions and trailing instructions cannot execute', () => {
  for (const phrase of [
    'apply inline', 'apply in/line to 2', 'apply in;line to 2', 'apply inline to 2 and delete',
    'apply inline to ٢', 'Find 23 with inline', 'Find ２ with inline', 'Compare 2 with 3 for inline',
    'find 2 with upper lower inline', 'find 2 with a a ball terminal', 'find 2 with',
    'find 2 with upper inline and lower serif on the same part', 'find 2 with inline without inline',
    'find 2 with curled curl', 'find 2 with curl curling inward and ball terminal somewhere',
    'find 2 with inline and inline', 'find 2 with inline and inline somewhere', 'find 2 with inline somewhere',
    'find 2 with inline and', 'find 2 with inline and draw', 'find 2 with inline now',
    'find 2 with inline without curl on a different part', 'find 2 with inline then apply it',
    'apply observedInline to 2', 'find 2 with ballTerminal', 'define', '/tmp/private.otf', '!',
  ]) assert.equal(map(phrase).intent, 'unsupported', phrase);
  assert.throws(() => map('  '), { field: 'phrase' });
  const text = 'Find 2 with ' + 'é'.repeat(250);
  assert.equal(Buffer.byteLength(text), 512);
  assert.equal(map(text).intent, 'clarify');
  assert.throws(() => map(text + '?'), { code: 'phrase-too-large', field: 'phrase' });
});

function session() {
  const words = createWordQueue();
  const current = { project: 'p', projectRevision: 'r', grammar: NUMERAL_GRAMMAR, vocabulary: 'v' };
  return { words, current, ...createNumeralMapper({ words, revisions: () => current }) };
}

test('answer binds a single offered choice to unchanged text, revisions and session', () => {
  const s = session();
  const phrase = 'Find 2 with ball terminal and inward curl';
  const open = () => s.start(phrase, 'designer').token;
  const token = open();
  assert.equal(s.answer(phrase, token, 'samePart').scope, 'samePart');
  assert.equal(s.answer(phrase, token, 'samePart').constraint, 'stale-clarification');
  assert.equal(s.answer(phrase + ' ', open(), 'samePart').constraint, 'stale-clarification');
  assert.equal(s.answer(phrase, open(), 'other').constraint, 'choice');
  assert.equal(session().answer(phrase, open(), 'samePart').constraint, 'stale-clarification');
  for (const key of Object.keys(s.current)) {
    const pending = open();
    s.current[key] += 'x';
    assert.equal(s.answer(phrase, pending, 'samePart').constraint, 'stale-clarification');
  }
  const ask = s.start('Inline', 'designer');
  assert.match(ask.question, /channel/);
  ask.request.choices.push('treatment:serif');
  assert.equal(s.answer('Inline', ask.token, 'treatment:serif').constraint, 'choice');
  const next = s.start('Inline', 'designer');
  assert.deepEqual(s.answer('Inline', next.token, 'treatment:inline'),
    { schema: 'numeral-request/1', intent: 'define', concept: 'treatment:inline' });
});

test('only an explicit designer action can queue the original unknown term', () => {
  const s = session();
  s.words.note('existing context');
  const phrase = 'Find 2 with a  Zorbule?';
  for (const origin of ['source', 'caption', 'model', undefined]) {
    assert.equal(s.start('Apply inline to 2', origin).request.constraint, 'origin');
    assert.equal(s.recordUnknown(phrase, s.start(phrase, origin).token), false);
  }
  for (const text of ['Inline', 'curl', 'private.otf', 'find 2 with inline then apply it', 'Apply inline to 2']) {
    assert.equal(s.recordUnknown(text, s.start(text, 'designer').token), false);
  }
  for (const phrase of ['Find 2 with a quorl terminal', 'Define quorl stroke']) {
    const ask = s.start(phrase, 'designer');
    assert.equal(ask.request.reason, 'modifier');
    assert.equal(phrase.slice(...ask.request.span), 'quorl');
    assert.equal(s.recordUnknown(phrase, ask.token), false);
  }
  const compound = 'Find 2 with a zorbule quorl';
  const unknown = s.start(compound, 'designer');
  assert.equal(unknown.request.reason, 'unknown');
  assert.equal(s.recordUnknown(compound, unknown.token), false);
  const stale = s.start(phrase, 'designer');
  s.current.vocabulary = 'fresh';
  assert.equal(s.recordUnknown(phrase, stale.token), false);
  const ask = s.start(phrase, 'designer');
  assert.equal(phrase.slice(...ask.request.span), 'Zorbule');
  ask.request.span = [0, 4];
  assert.equal(s.words.size, 0);
  assert.equal(s.recordUnknown(phrase, ask.token), true);
  assert.equal(s.recordUnknown(phrase, ask.token), false);
  assert.equal(s.words.request, 'existing context');
  assert.deepEqual(s.words.open().map(e => [e.term, e.count, e.requests]), [['zorbule', 1, [phrase]]]);
});
