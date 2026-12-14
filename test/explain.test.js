// man and explain (src/agent/explain.js, readTools.js describe; docs/design/cli-ideas.md section 7).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('man is help is describe, with an op\'s former names and the words people use for it', async () => {
  const s = fresh();
  const m = await runCommand(s, 'man nudge');
  assert.equal(m.name, 'nudgeNodes', 'an old name opens the current page');
  assert.deepEqual(m.formerNames, ['nudge']);
  assert.deepEqual(await runCommand(s, 'man insertNode'), await runCommand(s, 'help insertNode'));
  assert.ok((await runCommand(s, 'man insertNode')).alsoCalled.includes('add point'));
  const c = await runCommand(s, 'man explain');
  assert.equal(c.command, 'explain');
  assert.ok(c.flags.includes('--on <value>'));
  const g = await runCommand(s, 'man gesture');
  assert.equal(g.effect, 'edit', 'a command with no model tool shows its declaration');
  assert.ok(g.flags.includes('--all-masters'));
});

test('explain shows an op on a copy, before and after, and leaves the font, history and handles alone', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  const r = await runCommand(s, 'explain insertNode segment=s7 at.arc=0.5 --on n');
  assert.equal(r.explain, 'insertNode');
  assert.match(r.text, /^1 glyph, 2 masters/);
  assert.ok(r.diff.glyphs[0].masters[0].added.length === 3, 'a node and its two handles');
  assert.match(r.before, /^<svg/);
  assert.notEqual(r.after, r.before);
  assert.equal(JSON.stringify(s.font), before);
  assert.equal(s.state.undoStack.length, 0);
  assert.equal(s.state.proposals.size, 0);
  const p = await runCommand(s, 'edit nudgeNodes ids=n2 dx=1 dy=0 --propose');
  assert.equal(p.proposal, '$p1', 'explain took no $p number in this session');
});

test('explain a treatment in another master, and a selector with its matches marked', async () => {
  const s = fresh();
  const t = await runCommand(s, 'explain inkTrap --depth 20 --on n --master Bold');
  assert.equal(t.master, 'Bold');
  assert.equal(s.state.master, s.font.masters[0].id, 'the master in view is unchanged');
  assert.ok(t.after.length > t.before.length, 'the trap is drawn in the after picture');
  const sel = await runCommand(s, "explain --selector 'corner[concave][sharp]' --on n");
  assert.deepEqual(sel.matches, ['n/Light/p1/n19']);
  assert.match(sel.svg, /<circle cx="120" cy="-440"/);
  assert.equal(s.state.sets.size, 0, 'the find ran in the copy, so no set is left here');
  await assert.rejects(runCommand(s, 'explain wobble --on n'), /wobble is neither an op nor a treatment/);
  await assert.rejects(runCommand(s, 'explain insertNode --on zz'), /no glyph zz/);
});

test('review fixes: words keep their definitions, after draws the --on glyph, selection and sets carry over, scopes and whys work', async () => {
  const s = fresh();
  const d = await runCommand(s, 'define master');
  assert.ok(!d.command, 'a word the vocabulary defines is defined, not read as a command');
  assert.ok(d.prefLabel || d.definition || d.ambiguous);
  const v = await runCommand(s, "explain inkTrap 'all / all >> corner[concave][sharp]' --depth 20 --on v");
  assert.equal(v.on, 'v');
  assert.deepEqual(v.alsoChanges, ['n'], 'the other glyph the edit changes is named');
  assert.notEqual(v.after, (await runCommand(s, 'explain inkTrap --depth 20 --on n')).after, 'after draws v, not the first glyph changed');
  await runCommand(s, 'find n / all >> corner[concave][sharp]');
  const fromSet = await runCommand(s, 'explain inkTrap $c1 --depth 20');
  assert.equal(fromSet.diff.glyphs[0].glyph, 'n', 'a set of the session is read in the copy');
  const scoped = await runCommand(s, "explain --selector 'n >> corner[concave][sharp]'");
  assert.equal(scoped.count, 2, 'a glyph scope with no master is the selector as written');
  assert.equal((scoped.svg.match(/<circle/g) ?? []).length, 1, 'only the master drawn is marked');
  const seg = await runCommand(s, "explain --selector 'segment[curve]' --on n");
  assert.equal((seg.svg.match(/<circle/g) ?? []).length, seg.count, 'a segment is marked at the node that ends it');
  const why = await runCommand(s, 'explain nudgeNodes ids=n2 dx=10 dy=0 --on n -- show me');
  assert.match(why.text, /n2 by \(10, 0\)/);
  await assert.rejects(runCommand(s, 'explain nudgeNodes ids=n2 dx=1 dy=0 --plan'), /it always plans on a copy/);
  await assert.rejects(runCommand(s, 'explain insertNode --on --master Bold'), /--on needs a value/);
  await runCommand(s, "explain --selector 'corner[wobbly]' --on n").catch(() => {});
  assert.ok(JSON.stringify(s.words?.list?.() ?? s.tools.words()).includes('wobbly'), 'an unknown word is queued in the session');
});

test('second review: what apply, edit and find take, explain takes; mixes it cannot show are refused', async () => {
  const s = fresh();
  const words = await runCommand(s, 'explain ink traps --on n');
  assert.equal(words.explain, 'ink traps', 'a treatment of several words is found as apply finds it');
  assert.equal(words.diff.glyphs[0].masters[0].treatments.added[0].type, 'inkTrap');
  const lex = await runCommand(s, "explain --selector 'glyphs(n).masters(all).corners(side=concave)'");
  assert.equal(lex.count, 4, 'a lexicon selector keeps its own scope');
  await assert.rejects(runCommand(s, "explain inkTrap --selector 'corner[sharp]' --on n"), /--selector shows matches only/);
  await assert.rejects(runCommand(s, "explain --selector 'corner[sharp]' -- why"), /--selector shows matches only/);
  const json = await runCommand(s, 'explain [{"op":"nudgeNodes","args":{"ids":["n2"],"dx":5,"dy":0}}] --on n');
  assert.equal(json.diff.glyphs[0].masters[0].moved[0].id, 'n2', 'a JSON step body goes to edit as written');
  await assert.rejects(runCommand(s, 'explain nudgeNodes ids=n2 dx=1 dy=0 --glyph o'), /name the glyph with --on/);
  const t = createSession({ font: createSampleFont(), glyph: 'o' });
  t.tools.edit([{ op: 'addIntermediate', args: { glyph: 'o', master: 'Light', location: { wght: 400 } } }], { why: 'Brace o' });
  t.canvas.setMaster(`${t.font.masters.find((m) => m.name === 'Light').id}~i1`);
  assert.ok((await runCommand(t, 'explain nudgeNodes ids=n2 dx=1 dy=0 --on n')).diff, 'a glyph with no intermediate layer is shown in its master');
  const marked = await runCommand(t, "explain --selector 'node'");
  assert.equal(marked.svg.split('<circle').length - 1, marked.count, 'marks come from the layer in view');
});
