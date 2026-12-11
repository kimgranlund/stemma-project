import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCases, runCase } from '../evals/run.mjs';

test('every geometric eval case passes with its reference calls', async () => {
  const cases = loadCases();
  assert.ok(cases.length >= 50, `expected about 50 cases, found ${cases.length}`);
  const failed = [];
  for (const c of cases) {
    const r = await runCase(c);
    if (!r.pass) failed.push(`${r.id}: ${r.failures.join('; ')}`);
  }
  assert.deepEqual(failed, []);
});

test('eval assertions fail when the calls do the wrong thing', async () => {
  // Negative controls: the right assertions with wrong calls must not pass.
  const byId = Object.fromEntries(loadCases().map((c) => [c.id, c]));
  const wrong = [
    { ...byId['masters-all'], calls: ['edit nudge ids=n2 dx=10 dy=0'] },
    { ...byId['vague-sharp'], calls: ['find all / all >> corner[turnAngle>=80]'] },
    { ...byId['autonomy-direct'], calls: ['propose nudge ids=n2 dx=0 dy=5 -- Nudge up'] },
    { ...byId['rounding-on'], settings: { font: { rounding: { enabled: false } } } },
    { ...byId['node-move-alone'], calls: ['edit moveNodes ids=n7 dx=0 dy=10'] },
    { ...byId['error-unknown-op'], calls: ['edit nudge ids=n2 dx=1 dy=0'] },
    { ...byId['model-edit-middle'], calls: [{ tool: 'edit', input: { steps: [{ op: 'insertNode', args: { segment: 's7', at: { t: 0.5 } } }], why: 'Add a point' } }] },
    { ...byId['model-bad-call-teaches'], calls: [{ tool: 'edit', input: { steps: [{ op: 'insertNode', args: { segment: 's7', at: { t: 0.9 } } }], why: 'Add a point' } }] },
  ];
  for (const c of wrong) assert.equal((await runCase(c)).pass, false, `${c.id} should fail with the wrong calls`);
});
