// The independent grader for recorded agent runs (evals/grade-runs.mjs, rule X10): it replays a
// record's script and scores it, and a recorded verdict that the replay does not reproduce fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { casesById, gradeRun, changedCases, driftOf } from '../evals/grade-runs.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const cases = casesById(read('evals/agent.json'));
const run = JSON.parse(read('evals/runs/2026-12-13-ui-context-main-medium.json')); // three recorded fails
const passRun = JSON.parse(read('evals/runs/2026-12-12-image-medium.json')); // three recorded passes

test('a recorded run is reproduced by replaying its scripts, passes and fails alike', async () => {
  for (const r of [run, passRun]) {
    const g = await gradeRun(r, cases);
    assert.ok(g.graded >= 3, 'records were graded');
    assert.deepEqual(g.mismatches, []);
  }
  assert.equal((await gradeRun(passRun, cases)).passed, 3);
});

test('negative control: a record that claims a pass its script does not earn is caught', async () => {
  const forged = structuredClone(run);
  const rec = forged.repeats[0].records[0];
  rec.script = ['status'];
  rec.pass = true;
  const g = await gradeRun(forged, cases);
  assert.equal(g.mismatches.length, 1);
  assert.match(g.mismatches[0], /recorded pass, replayed fail/);
});

test('edited and deleted cases are listed against the base', () => {
  const base = new Map([['a', { id: 'a', expect: [1] }], ['b', { id: 'b' }], ['c', { id: 'c' }]]);
  const head = new Map([['a', { id: 'a', expect: [2] }], ['c', { id: 'c' }], ['d', { id: 'd' }]]);
  assert.deepEqual(changedCases(base, head), ['a: changed', 'b: deleted']);
});

/** The first record that passed, with its repeat. */
const passing = (r) => r.repeats.flatMap((rep) => rep.records.map((rec) => ({ rep, rec }))).find(({ rec }) => rec.pass);

test('a chat that stopped is a fail on replay too, as it was live', async () => {
  const stopped = structuredClone(passRun);
  const { rec } = passing(stopped);
  rec.pass = false;
  rec.failures = ['the chat stopped: no answer'];
  const g = await gradeRun(stopped, cases, new Map(), { only: (r) => r === rec });
  assert.equal(g.graded, 1);
  assert.deepEqual(g.mismatches, []);
});

test('a record that claims a pass nothing can grade fails: no script, an infrastructure error, or an unknown case', async () => {
  for (const forge of [(r) => { delete r.script; }, (r) => { r.infra = true; }, (r) => { r.id = 'no-such-case'; }]) {
    const forged = structuredClone(passRun);
    const { rec } = passing(forged);
    forge(rec);
    const g = await gradeRun(forged, cases, new Map(), { only: (r) => r === rec });
    assert.equal(g.mismatches.length, 1, JSON.stringify(g));
    assert.match(g.mismatches[0], /recorded pass, but it cannot be graded/);
  }
  // A failed record for an unknown case is listed, not an error.
  const unknown = structuredClone(passRun);
  const { rec } = passing(unknown);
  rec.id = 'no-such-case';
  rec.pass = false;
  const g = await gradeRun(unknown, cases, new Map(), { only: (r) => r === rec });
  assert.deepEqual([g.mismatches, g.unknown], [[], ['no-such-case']]);
});

test('records listed in replay-drift.json are skipped, and only the records a change touches are graded', async () => {
  const forged = structuredClone(passRun);
  const { rec } = passing(forged);
  rec.script = ['status'];
  const drift = driftOf(JSON.stringify({ drift: [{ run: 'x.json', id: rec.id, reason: 'on purpose' }] }));
  const g = await gradeRun(forged, cases, new Map(), { drift, file: 'x.json' });
  assert.ok(g.drift >= 1);
  assert.deepEqual(g.mismatches, []);
  const h = await gradeRun(forged, cases, new Map(), { only: (r) => r !== rec });
  assert.deepEqual(h.mismatches, []);
});

test('the reply is scored on every turn joined, as the live run scored it', async () => {
  const parity = JSON.parse(read('evals/runs/2026-12-13-cli-parity-medium.json'));
  const rep = parity.repeats.find((r) => r.records.some((x) => x.id === 'read-width'));
  const rec = structuredClone(rep.records.find((x) => x.id === 'read-width'));
  // The answer came in the first turn and a short follow-up closed the chat.
  rec.replies = [...rec.replies, 'Anything else?'];
  const g = await gradeRun({ repeats: [{ repeat: 1, records: [rec] }] }, cases);
  assert.equal(g.graded, 1);
  assert.deepEqual(g.mismatches, []);
});

test('a change to what the model sees needs a clean run recorded with the new view (Kim, 13 December 2026)', async () => {
  const { needsFreshRun, modelView, VIEW_KEYS } = await import('../evals/modelView.mjs');
  const view = await modelView(fileURLToPath(new URL('..', import.meta.url)));
  assert.deepEqual(Object.keys(view), VIEW_KEYS);
  // The system prompt hashed is the file the gateway config names, as the gateway sends it.
  const { hash } = await import('../evals/modelView.mjs');
  assert.equal(view.system, hash(readFileSync(new URL(`../gateway/${JSON.parse(read('gateway/config.json')).systemFile}`, import.meta.url))));
  const head = { ...view, tools: 'new' };
  const records = [{ repeat: 1, records: [{ id: 'x' }] }];
  const fresh = { dirty: false, ...head, repeats: records };
  // Unchanged view: nothing needed.
  assert.equal(needsFreshRun(view, view, []).missing, false);
  // Changed view: a clean run with the new view and a record satisfies it.
  assert.deepEqual(needsFreshRun(view, head, [fresh]), { changed: true, missing: false, keys: ['tools'] });
  // Negative controls: no run, a dirty run, a run with the old view, an empty run.
  assert.equal(needsFreshRun(view, head, []).missing, true);
  assert.equal(needsFreshRun(view, head, [{ ...fresh, dirty: true }]).missing, true);
  assert.equal(needsFreshRun(view, head, [{ ...fresh, tools: view.tools }]).missing, true);
  assert.equal(needsFreshRun(view, head, [{ ...fresh, repeats: [] }]).missing, true);
  // An unreadable base view counts as changed.
  assert.equal(needsFreshRun(null, view, []).missing, true);
});

test('the other models of the picker need no run; everything else in the gateway config does', async () => {
  const { configSeen, modelView, hash } = await import('../evals/modelView.mjs');
  const config = JSON.parse(read('gateway/config.json')), { choices } = config, [first, ...others] = choices.models;
  const seen = (c, picked) => hash(JSON.stringify(configSeen(c, picked)));
  assert.equal(first.id, config.model);
  assert.ok(others.length);
  assert.equal((await modelView(fileURLToPath(new URL('..', import.meta.url)))).config, seen(config));
  assert.equal(seen({ ...config, choices: { ...choices, models: [first] } }), seen(config), 'one that leaves the list');
  assert.equal(seen({ ...config, choices: { ...choices, models: [{ id: 'claude-x-9', label: 'X' }, ...choices.models] } }), seen(config), 'one that joins it');
  for (const [what, changed] of Object.entries({
    'the default model': { ...config, model: others[0].id },
    'its own settings': { ...config, choices: { ...choices, models: [{ ...first, request: { fallbacks: null } }, ...others] } },
    'the efforts': { ...config, choices: { ...choices, efforts: ['medium'] } },
    'the request': { ...config, request: { ...config.request, max_tokens: 1 } },
    'the betas': { ...config, betas: [] },
    'the API version': { ...config, anthropicVersion: 'x' },
    'the prompt file': { ...config, systemFile: 'x.md' },
    'the limits': { ...config, limits: { ...config.limits, maxImages: 1 } },
  })) assert.notEqual(seen(changed), seen(config), what);
  // A run that picks a model of its own counts that one too, as the render study does.
  const sonnet = 'claude-sonnet-5-6', other = { ...config, choices: { ...choices, models: choices.models.map((m) => (m.id === sonnet ? { ...m, request: { fallbacks: null } } : m)) } };
  assert.equal(seen(other), seen(config));
  assert.notEqual(seen(other, sonnet), seen(config, sonnet));
  assert.equal((await modelView(fileURLToPath(new URL('..', import.meta.url)), sonnet)).config, seen(config, sonnet));
  assert.match(read('evals/references/render-run.mjs'), /modelView\(root, live \? pick\.model : undefined\)/);
});
