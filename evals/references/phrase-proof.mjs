// Compare complete worker proofs and every page to the sealed phrase oracle (#823).
import assert from 'node:assert/strict';
import { checkReferenceAnswer } from '../../src/reference/index.js';
import { vocab } from '../../src/vocab/index.js';
import { scan } from './phrases-v1/scan.mjs';

export const bytes = value => Buffer.byteLength(JSON.stringify(value));
const ordered = groups => groups.slice().sort(([a], [b]) => a.occurrenceId.localeCompare(b.occurrenceId));

// The sealed keys cover confirmations only. Independently scan a copy that
// admits pending readings, then remove already confirmed groups. Edition 1
// has at most one eligible occurrence per digit per complete instance.
function proposals(rows, request, confirmed) {
  if (request.predicates.some(p => p.state === 'absent')) return [];
  const copy = structuredClone(rows);
  for (const row of copy) {
    for (const history of [row.identity, ...row.claims.map(c => c.history)]) {
      const last = history.at(-1);
      if (last.review.status === 'pending' && (!last.state || last.state === 'present')) last.review.status = 'accepted';
    }
  }
  const ids = new Set(confirmed.map(group => group[0].occurrence));
  return scan(copy, request).filter(group => !ids.has(group[0].occurrence));
}

function expected(rows, request, groups) {
  return groups.map(group => group.map(({ occurrence, witnesses }, i) => {
    const row = rows.find(r => r.id === occurrence);
    return {
      occurrenceId: occurrence, sourceId: row.sourceId, identityRevision: row.identity.at(-1).revision,
      subject: { kind: 'scalar', value: request.digits[i] },
      witnesses: witnesses.map(([partId, concept, revision], j) => {
        const { concept: requested, state, position } = request.predicates[j];
        return { requested, concept, partId, revision, state, ...(position ? { position } : {}) };
      }),
    };
  }));
}

function reading(entry, revision) {
  assert.equal(entry.revision, revision);
  assert.equal(entry.review.disputed, false);
  return { basis: entry.basis, status: entry.review.status };
}

function verifyGroup(view, rows, snapshot, { hits, instance }, citations) {
  assert.equal(hits.length, citations.length);
  for (const [i, hit] of hits.entries()) {
    const { occurrenceId, sourceId, witnesses, subject, identityRevision } = citations[i];
    const { occurrence: row, locatorId, instance: resolved } = view.inspect(snapshot, occurrenceId);
    assert.equal(instance, resolved);
    const original = rows.find(r => r.id === occurrenceId);
    assert.equal(row.id, occurrenceId);
    assert.deepEqual(row.locator, original.locator);
    assert.deepEqual(row.instance, original.instance);
    assert.equal(row.sourceId, sourceId);
    assert.equal(row.identity.at(-1).character, subject.value);
    assert.deepEqual(hit, {
      occurrenceId, sourceId, locatorId, digit: subject.value, ...reading(row.identity.at(-1), identityRevision),
      witnesses: witnesses.map(({ concept, partId, requested, revision, state, position }) => {
        const claim = row.claims.find(c => c.partId === partId && c.concept === concept);
        const last = claim.history.at(-1);
        assert.equal(last.state, state);
        return { requested, actual: concept, partId, state, ...(position ? { position } : {}), ...reading(last, revision) };
      }),
    });
  }
}

// Keep all durable fields in the replay comparison. Cursor tokens are local
// and single-use, so compare their presence, not their random strings.
export async function pages(host, rows, key, request, mode, limit, measure) {
  const { view, snapshot, ranked } = host;
  const { allowed } = key;
  const pending = mode === 'confirmed' ? [] : proposals(rows, request, allowed);
  // A comparison can have all digits covered yet no compatible instance.
  const eligible = request.intent === 'find' ? rows :
    rows.filter(row => row.release !== null && !Object.values(row.instance).includes(null));
  const missing = request.digits.filter(digit => !scan(eligible, { ...request, intent: 'find', digits: [digit] }).length);
  const reason = request.intent === 'find' ? 'no-confirmed-match' : 'no-shared-instance';
  const proofs = await ranked(request, mode);
  assert.equal(proofs.ranIn, 'workers');
  assert.deepEqual(ordered(proofs.confirmed), ordered(expected(rows, request, allowed)));
  assert.deepEqual(ordered(proofs.proposals), ordered(expected(rows, request, pending)));
  const stream = [], offset = { confirmed: 0, proposals: 0 };
  let cursor = null;
  do {
    const answer = await view.page(request, { mode, limit, cursor });
    const size = bytes(answer);
    assert.ok(size <= 4096, 'wire overflow ' + size);
    assert.ok(!answer.diagnostic, answer.diagnostic?.code);
    checkReferenceAnswer(answer, { request, mode, limit, snapshot }, vocab);
    assert.deepEqual(answer.unresolved, allowed.length ? [] : [reason]);
    assert.deepEqual(answer.missing, missing);
    for (const kind of ['confirmed', 'proposals']) {
      for (const group of answer[kind]) {
        if (kind === 'proposals') assert.equal(offset.confirmed, proofs.confirmed.length);
        verifyGroup(view, rows, snapshot, group, proofs[kind][offset[kind]++]);
      }
    }
    const n = answer.confirmed.length + answer.proposals.length;
    assert.ok(n <= limit && (n || (!cursor && !answer.cursor)));
    measure(size, n);
    cursor = answer.cursor;
    stream.push({ ...answer, cursor: cursor !== null });
  } while (cursor !== null);
  assert.equal(offset.confirmed, allowed.length);
  assert.equal(offset.proposals, pending.length);
  return stream;
}
