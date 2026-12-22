// Mutation controls for #823. Probe tiny copies of the public ledger with typed requests.
import assert from 'node:assert/strict';
import { digest, fixtureContext } from './phrases-v1/fixture.mjs';

const upper = { concept: 'specimen:ball-terminal', state: 'present', position: 'upper' };
const inward = { concept: 'specimen:inward-curl', state: 'present' };
const absent = { concept: 'specimen:terminal-curl', state: 'absent' };
const find = (digit, ...predicates) => ({ schema: 'numeral-request/1', intent: 'find',
  digits: [digit], scope: 'samePart', predicates });
const attached = find('2', upper, inward);

async function access(row, open) {
  const context = fixtureContext();
  const pixels = Uint8Array.of(0, 0, 0, 255);
  const permissions = { store: true, process: true, display: true, redistribute: true };
  context.previews = new Map([[row.id, { width: 1, height: 1, digest: digest(pixels),
    evidenceDigest: row.locator.fileDigest, permissions }]]);
  let approved = true;
  context.assertCurrent = () => { if (!approved) throw Error('Revoked approval'); };
  const { view, pin } = await open([row], context, new Map([[row.id, pixels]]));
  const { snapshot, confirmed } = await view.page(attached);
  assert.equal(confirmed[0].hits[0].occurrenceId, row.id);
  const inspect = binding => view.inspect(binding, row.id, { preview: true });
  assert.deepEqual(inspect(snapshot).preview.rgba, pixels);
  const changed = { ...pin, digest: digest('different release') };
  assert.throws(() => inspect({ ...snapshot, collection: changed }), /Stale reference/);
  permissions.display = false;
  const denied = inspect(snapshot);
  assert.equal(denied.preview, null);
  assert.equal(denied.occurrence.id, row.id);
  assert.throws(() => view.exportCollection(snapshot), /Redistribution denied/);
  approved = false;
  assert.throws(() => inspect(snapshot), /Revoked approval/);
  const rejected = await view.page(attached);
  assert.equal(rejected.diagnostic.code, 'stale-reference');
  assert.equal(rejected.confirmed, undefined);
}

export async function controls(rows, open) {
  const copy = id => structuredClone(rows.find(row => row.id === id));
  async function expect(sample, request, ids) {
    const { view } = await open(sample);
    const reply = await view.page(request, { mode: 'includeProposals' });
    assert.equal(reply.diagnostic, undefined);
    assert.equal(reply.cursor, null);
    assert.deepEqual(reply.confirmed.map(group => group.hits[0].occurrenceId), ids);
    assert.deepEqual(reply.proposals, []);
  }

  const a = copy('A'), b = copy('B');
  await expect([a, b], attached, ['A']);
  const curl = row => row.claims.find(c => c.concept === inward.concept);
  for (const [row, part] of [[a, 'b'], [b, 'a']]) {
    curl(row).partId = part;
    curl(row).history[0].evidence.partId = part;
  }
  await expect([a, b], attached, ['B']);

  const disputed = copy('A');
  const previous = curl(disputed).history[0];
  curl(disputed).history.push({ ...previous, revision: 2, review: { ...previous.review,
    disputed: true, at: '2026-12-22T00:00:01Z' } });
  await expect([disputed], attached, []);

  const j = copy('J');
  const without = find('3', upper, absent);
  await expect([j], without, ['J']);
  const child = structuredClone(j.claims.find(c => c.concept === absent.concept));
  child.concept = inward.concept;
  child.history[0].state = 'present';
  j.claims.push(child);
  await expect([j], without, []);
  await expect([j], find('3', upper, inward), []);

  // O uses font coordinates, P image coordinates. Both touch the midpoint from above.
  const font = copy('O'), image = copy('P');
  const top = find('4', upper);
  await expect([font, image], top, ['O', 'P']);
  image.parts[0].box = [...font.parts[0].box];
  await expect([font, image], top, ['O']);
  await expect([font, image], find('4', { ...upper, position: 'lower' }), ['P']);
  font.parts[0].box[1]--;
  await expect([font], top, []);
  const crossing = copy('P');
  crossing.parts[0].box[3]++;
  await expect([crossing], top, []);

  await access(copy('A'), open);
  return ['part swap', 'later dispute', 'absence conflict', 'axis flip', 'midpoint ±1',
    'changed pin', 'revoked preview', 'revoked approval'];
}
