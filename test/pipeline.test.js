// Pipes, sequences and set algebra on the command line (src/agent/pipeline.js, docs/design/cli-ideas.md section 2).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { splitTop, commandParts } from '../src/agent/pipeline.js';

const fresh = (font = createSampleFont()) => createSession({ font, glyph: 'n' });
const traps = (s, glyph = 'n') => Object.values(s.font.glyphs[glyph].layers).flatMap((l) => (l.treatments ?? []).filter((t) => t.type === 'inkTrap'));
const lineSets = (s) => [...s.state.sets.keys()].filter((k) => String(k).startsWith('$_'));

test('splitTop splits outside quotes and brackets and before the why; commandParts needs a command on each side', () => {
  assert.deepEqual(splitTop("find 'a | b' | inspect", '|'), ["find 'a | b'", 'inspect']);
  assert.deepEqual(splitTop('edit [{"op":"x","args":{"t":"a|b"}}] | check', '|'), ['edit [{"op":"x","args":{"t":"a|b"}}]', 'check']);
  assert.deepEqual(splitTop('find n / all >> corner | apply inkTrap -- traps | and more', '|'), ['find n / all >> corner', 'apply inkTrap -- traps | and more'], 'the why keeps its pipe');
  assert.deepEqual(splitTop("view --proof Kim's | inspect", '|'), ["view --proof Kim's", 'inspect'], 'a lone apostrophe is not a quote');
  assert.equal(commandParts('view --proof HOH|nn', '|'), null, 'nn is not a command, so the line is not a pipeline');
  assert.equal(commandParts('find n / all >> corner', '|'), null);
});

test('find | apply | check commits one undo step labelled with the why, and $_ is gone after the line', async () => {
  const s = fresh();
  const r = await runCommand(s, "find 'n / all >> corner[concave][sharp]' | apply inkTrap --depth 20 | check -- Traps on n");
  assert.equal(r.committed, true);
  assert.equal(r.undoLabel, 'Traps on n');
  assert.equal(s.state.undoStack.length, 1, 'one undo step for the whole line');
  assert.ok(traps(s).length >= 2, 'the traps are placed');
  assert.equal(s.state.proposals.size, 0);
  assert.deepEqual(lineSets(s), [], '$_ lives for the line only');
  assert.equal(s.scriptText().split('\n').pop(), "find 'n / all >> corner[concave][sharp]' | apply inkTrap --depth 20 | check -- Traps on n", 'the script holds the line as one act');
  // The script replays to the same font.
  const t = fresh();
  for (const line of s.scriptText().split('\n')) await runCommand(t, line);
  const layers = (x) => JSON.stringify(x.font.glyphs.n.layers); // glyph ids are minted fresh on each run
  assert.equal(layers(t), layers(s));
});

test('a pipeline over the review threshold leaves its proposal open, however clean the check', async () => {
  const font = createSampleFont();
  const s = fresh({ ...font, settings: { ...font.settings, agent: { reviewThreshold: { glyphs: 1 } } } });
  const r = await runCommand(s, 'find all / all >> corner[concave][sharp] | apply inkTrap --depth 20 | check -- Traps everywhere');
  assert.equal(r.committed, false);
  assert.equal(r.open, true);
  assert.match(r.reason, /touches 2 glyphs, more than 1/);
  assert.equal(s.state.proposals.size, 1);
  assert.equal(s.state.undoStack.length, 0);
  assert.equal(traps(s).length, 0, 'nothing applied');
});

test('without a check stage the edit runs as it would on its own line', async () => {
  const s = fresh();
  const r = await runCommand(s, "find 'n / all >> corner[concave][sharp]' | apply inkTrap --depth 20");
  assert.equal(r.applied, true);
  assert.equal(s.state.undoStack.length, 1);
});

test('set algebra: & + - with spaces, for the line only, and ; runs each part as its own line', async () => {
  const s = fresh();
  const [sharp, inside] = await runCommand(s, 'find all / all >> corner[sharp] --as $sharp ; find all / all >> corner[concave] --as $in');
  const both = await runCommand(s, 'inspect $sharp & $in --full');
  const minus = await runCommand(s, 'inspect $sharp - $in --full');
  const either = await runCommand(s, 'inspect $sharp + $in --full');
  const ids = (r) => r.items.map((x) => x.address);
  assert.ok(both.count > 0 && minus.count > 0);
  assert.equal(both.count + minus.count, sharp.count, 'sharp is split exactly into its inside and outside corners');
  assert.ok(ids(minus).every((a) => !ids(both).includes(a)));
  assert.equal(either.count, sharp.count + inside.count - both.count);
  assert.deepEqual(lineSets(s), [], 'the sets algebra made are gone');
  await assert.rejects(runCommand(s, 'inspect $sharp & $nope'), /\$nope: no such set\. Sets: \$sharp, \$in/);
});

test('a stage that cannot read a set, two edits, or a file step is refused before anything runs', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  await assert.rejects(runCommand(s, 'find n / all >> corner | status'), /status: takes no set, so it cannot read \$_/);
  await assert.rejects(runCommand(s, 'edit moveNodes ids=n2 dx=1 dy=0 | apply inkTrap'), /One edit per pipeline/);
  await assert.rejects(runCommand(s, 'find n / all >> corner | save'), /cannot be a stage of a pipeline/);
  assert.equal(JSON.stringify(s.font), before);
  assert.match(s.scriptText(), /# failed \(person\): find n \/ all >> corner \| status/);
});

test('apply takes a why after a lone --, as edit does', async () => {
  const s = fresh();
  const r = await runCommand(s, "apply inkTrap 'n / all >> corner[concave][sharp]' --depth 20 -- Open the joins");
  assert.equal(r.why, 'Open the joins');
  assert.equal(r.params.depth, 20);
});
