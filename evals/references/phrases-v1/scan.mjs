// Independent direct scan for auditing manually keyed confirmed sets. No parser, worker,
// search implementation, index, ranking, diversification or page size enters this oracle.
import { canonicalJSON } from '../../../src/core/digest.js';
import { vocab } from '../../../src/vocab/index.js';

const current = entry => entry.review.status === 'accepted' && !entry.review.disputed && entry.basis !== 'stated';

function located(row, partId, position) {
  if (!position) return true;
  const bounds = row.parts.find(part => part.id === partId)?.box;
  if (!bounds) return false;
  const [, bottom, , top] = row.locator.box;
  const middle = (bottom + top) / 2;
  const high = (position === 'upper') === (row.locator.kind === 'font');
  return high ? bounds[1] >= middle : bounds[3] <= middle;
}

function candidates(row, predicate) {
  const matches = [];
  for (const { partId, history, concept } of row.claims) {
    const last = history.at(-1);
    if (!current(last) || predicate.state !== last.state || !located(row, partId, predicate.position)) continue;
    const positive = last.state === 'present';
    if (positive ? !vocab.isA(concept, predicate.concept) : concept !== predicate.concept) continue;
    const conflict = row.claims.some(other => {
      if (other.partId !== partId) return false;
      const reading = other.history.at(-1);
      if (positive) return current(reading) && reading.state === 'absent' && vocab.isA(concept, other.concept);
      return vocab.isA(other.concept, concept) && (reading.review.disputed ||
        (reading.review.status !== 'rejected' && reading.state === 'present'));
    });
    if (!conflict) matches.push([partId, concept, last.revision]);
  }
  return matches.sort();
}

function tuple(row, { predicates, scope }) {
  const [first, second] = predicates.map(p => candidates(row, p));
  for (const a of first) {
    if (!second) return [a];
    for (const b of second) {
      if (scope === 'sameOccurrence') return [a, b];
      if (a[0] !== null && b[0] !== null && (a[0] === b[0]) === (scope === 'samePart')) return [a, b];
    }
  }
}

function instance(row) {
  if (row.release === null || Object.values(row.instance).includes(null)) return null;
  const face = row.locator.kind === 'font' ? [row.locator.fileDigest, row.locator.faceIndex] : null;
  return canonicalJSON([row.sourceId, row.release, row.instance, face]);
}

// Each fixture has at most one eligible occurrence of a digit per complete instance.
// Generate the full Cartesian product before rejecting incomplete or split comparisons.
export function scan(rows, request) {
  if (!['find', 'compare'].includes(request.intent)) return [];
  let combinations = [[]];
  for (const digit of request.digits) {
    const next = [];
    for (const row of rows) {
      const identity = row.identity.at(-1);
      if (!current(identity) || identity.character !== digit) continue;
      const witnesses = tuple(row, request);
      if (witnesses) for (const group of combinations) next.push([...group, { row, witnesses }]);
    }
    combinations = next;
  }
  return combinations.filter(group => {
    if (group.length === 1) return true;
    const key = instance(group[0].row);
    return key !== null && group.every(c => instance(c.row) === key);
  }).map(group => group.map(({ row, witnesses }) => ({ occurrence: row.id, witnesses })))
    .sort(([a], [b]) => a.occurrence < b.occurrence ? -1 : a.occurrence > b.occurrence ? 1 : 0);
}
