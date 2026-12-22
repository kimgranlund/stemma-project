// Paired sketch experiment on public character specimens. No live calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { arms, attempt, packet, pick, simulate, study } from '../evals/references/render-study.mjs';
import { checkedCells, proposals } from '../evals/references/render-run.mjs';
import { overlap, reference, summarize, side } from '../evals/references/render-score.mjs';

const pics = await checkedCells();
const [t] = study.tasks;
const step = { op: 'addEllipse', args: { cx: 250, cy: 200, rx: 100, ry: 110 } };
const edit = { steps: [step], why: 'Test the edit path' };

test('one frozen cell per public source with only the intended difference between prompts', async () => {
  assert.equal(new Set(study.tasks.map(row => row.source)).size, 12);
  for (const [i, row] of study.tasks.entries()) {
    const [text, image, notes] = await Promise.all(arms.map(async arm => {
      const { body } = await packet(row, arm, pics[i]);
      assert.equal(body.model, pick.model);
      assert.equal(body.output_config.effort, 'medium');
      assert.ok(body.tools.some(tool => tool.name === 'edit'));
      assert.equal(body.messages.length, 1);
      return body.messages[0].content;
    }));
    assert.equal(image[1].type, 'image');
    assert.deepEqual(Buffer.from(image[1].source.data, 'base64'), Buffer.from(pics[i]));
    assert.deepEqual(text, [image[0], ...image.slice(3)]);
    assert.deepEqual(notes.slice(0, -1), image.slice(0, -1));
    assert.equal(notes.at(-1).text.split('\nSpecimen reading')[0], text.at(-1).text);
    assert.ok(!JSON.stringify(image).includes(row.reason));
    assert.ok(notes.at(-1).text.endsWith(row.reason));
  }
});

test('chat → edit → replay → undo, with receipts required on both rounds', async () => {
  const run = transport => attempt(t, 'image', pics[0], transport, pick.model);
  const ok = await run(simulate(edit, pick.model));
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.score > 0 && ok.undone && !ok.spill);
  assert.equal(ok.rounds.length, 2);
  for (const model of [null, 'claude-opus-5-6']) {
    const row = await run(simulate(edit, model));
    assert.equal(row.score, 0);
    assert.match(row.errors.join(), /model/);
  }
  const base = simulate(edit, pick.model);
  const row = await run(async function* () {
    yield { type: 'content_block_start', index: 1, content_block: { type: 'fallback' } };
    yield* base();
  });
  assert.ok(row.errors.includes('Fallback'));
  assert.equal(row.score, 0);
});

test('abstentions, hidden targets, open paths, out-of-bounds edits and excessive steps fail', async () => {
  for (const input of [null, { ...edit, steps: [{ ...step, glyph: 'n' }] },
    { ...edit, steps: [{ op: 'setWidth', args: { width: 7 } }] },
    { ...edit, steps: [{ op: 'addPath', args: { points: [[0, 0], [2, 2]], closed: false } }] },
    { ...edit, steps: [{ ...step, args: { ...step.args, cx: 1 } }] },
    { ...edit, steps: Array(25).fill(step) }]) {
    const row = await attempt(t, 'text', pics[0], simulate(input));
    assert.equal(row.score, 0);
    assert.ok(row.errors.length && !row.spill);
  }
});

test('uniform fit preserves proportions and catches a missing ornament', async () => {
  const run = args => attempt(t, 'text', pics[0], simulate({ ...edit, steps: [{ ...step, args }] }));
  const a = await run(step.args);
  const b = await run({ ...step.args, cx: 150, rx: 50, ry: 55 });
  const c = await run({ ...step.args, rx: 50 });
  assert.equal(overlap(a.mask, b.mask), 1);
  assert.ok(overlap(a.mask, c.mask) < 0.6);
  const dotted = await reference(pics[6]);
  const without = dotted.map((v, i) => i < side * 25 ? 0 : v);
  assert.ok(overlap(dotted, without) < 0.95);
});

test('a degenerate point or an invisible pair cannot change the fit of a visible ellipse', async () => {
  const path = points => ({ op: 'addPath', args: { points, closed: true } });
  const box = [[550, 600], [580, 600], [580, 660], [550, 660]];
  const triangle = [[0, 0], [20, 20], [10, 25]];
  for (const extra of [
    [path([[0, 0], [0, 0], [0, 0]])],
    [path([[0, 0], [5, 5], [12, 12]])],
    [path(box), path([...box].reverse())],
    [path(triangle), path([...triangle].reverse())],
  ]) {
    const input = { ...edit, steps: [step, ...extra] };
    const row = await attempt(t, 'text', pics[0], simulate(input));
    assert.match(row.errors.join(), /Degenerate outline|Invisible outline extent/);
    assert.equal(row.score, 0);
  }
});

test('the paired margin and win count must both hold against each baseline', () => {
  const rows = study.tasks.flatMap(({ id }) => arms.map(arm => ({
    id, arm, input: edit, errors: [], undone: true, score: arm === 'notes' ? 0.85 : 0.6,
  })));
  const grade = () => summarize(rows, study.tasks);
  assert.ok(grade().material);
  rows.forEach(row => { row.score = row.arm === 'notes' ? 0.8 : 0.75; });
  assert.ok(grade().material);
  rows[0].spill = true;
  assert.ok(!grade().material);
  rows[0].spill = false;
  const images = rows.filter(row => row.arm === 'image');
  images.forEach(row => { row.score = 0.79; });
  assert.ok(!grade().material);
  images.forEach((row, i) => { row.score = i < 7 ? 0.1 : 0.9; });
  assert.ok(!grade().material);
  rows[1] = rows[0];
  assert.throws(grade, /attempt/);
  assert.throws(() => proposals(rows), /proposal/);
});
