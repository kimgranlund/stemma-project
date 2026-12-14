// --plan and the diff format (docs/design/cli-ideas.md, section 3): a plan runs the line, prints what it
// would change by stable id and keeps nothing: no $p number, no undo step, no change to the font.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { takeFlags } from '../src/agent/commandSpecs.js';
import { editDiff, layerDiff, diffText } from '../src/agent/diffFormat.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const light = (s) => s.font.masters[0].id;
const nodes = (s, glyph = 'n') => s.font.glyphs[glyph].layers[light(s)].paths[0].points.filter((p) => p.kind === 'node');

test('edit --plan changes nothing, takes no $p number and no undo step, and is a comment in the script', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  const [a, b] = nodes(s);
  const text = await runCommand(s, `edit moveNodes ids=${a.id},${b.id} dx=10 dy=-4 --plan -- Nudge`);
  assert.equal(typeof text, 'string', 'a plan prints as text');
  assert.match(text, /^Plan \(nothing changed\): Nudge\. Run without --plan, it applies as one undo step\./);
  assert.match(text, new RegExp(`n Light: moved ${a.id} ${b.id} by \\(10, -4\\)`));
  assert.equal(JSON.stringify(s.font), before, 'the font is unchanged');
  assert.equal(s.state.undoStack.length, 0, 'no undo step');
  assert.equal(s.state.proposals.size, 0, 'no proposal kept');
  assert.equal(s.scriptText(), `# plan: edit moveNodes ids=${a.id},${b.id} dx=10 dy=-4 --plan -- Nudge`, 'a comment, so a replay runs nothing');
  const p = await runCommand(s, `edit moveNodes ids=${a.id} dx=1 dy=0 --propose`);
  assert.equal(p.proposal, '$p1', 'the plan took no $p number');
});

test('--plan --json returns the diff as data, keyed by stable id', async () => {
  const s = fresh();
  const [a] = nodes(s);
  const r = await runCommand(s, `edit moveNodes ids=${a.id} dx=0 dy=8 --plan --json`);
  assert.equal(r.planned, true);
  assert.equal(r.wouldApply, true);
  assert.deepEqual(r.diff.counts, { glyphs: 1, masters: 1, moved: 1 });
  assert.deepEqual(r.diff.glyphs, [{ glyph: 'n', change: 'edited', masters: [{ master: 'Light', moved: [{ id: a.id, dx: 0, dy: 8 }] }] }]);
});

test('a plan says when the real run would become a proposal, and why', async () => {
  const s = fresh();
  const r = await s.asAgent(() => runCommand(s, 'edit removeOverlap --plan --json'));
  assert.equal(r.planned, true);
  assert.match(r.wouldPropose, /removeOverlap always asks for review/);
  assert.equal(s.state.proposals.size, 0);
  // The person's line would apply: the caller policy holds no edit of theirs.
  assert.equal((await runCommand(s, 'edit removeOverlap --plan --json')).wouldPropose, undefined);
});

test('--plan and --propose do not mix; --json alone is refused', async () => {
  const s = fresh();
  const [a] = nodes(s);
  await assert.rejects(runCommand(s, `edit moveNodes ids=${a.id} dx=1 dy=0 --plan --propose`), /edit: --plan shows what the line would do and keeps nothing; --propose keeps it/);
  await assert.rejects(runCommand(s, `edit moveNodes ids=${a.id} dx=1 dy=0 --json`), /--json prints a plan as data; give it with --plan/);
  await assert.rejects(runCommand(s, 'find all / all >> corner --plan'), /unknown option --plan/, 'a read takes no --plan');
});

test('apply --plan lists the treatments it would place and the targets it skips, and keeps nothing', async () => {
  const s = fresh();
  await runCommand(s, 'find all / all >> corner[sharp]');
  const before = JSON.stringify(s.font);
  const r = await runCommand(s, 'apply inkTrap $c1 --depth 20 --plan --json');
  assert.equal(JSON.stringify(s.font), before);
  assert.equal(r.planned, true);
  const added = r.diff.glyphs.flatMap((g) => g.masters.flatMap((m) => m.treatments?.added ?? []));
  assert.ok(added.length >= 2 && added.every((t) => t.type === 'inkTrap' && t.target), 'each treatment names its type and target');
  assert.ok(r.diff.skipped.length > 0 && r.diff.skipped.every((x) => x.reason), 'skipped targets carry a reason');
  assert.equal(r.params?.depth ?? 20, 20, '--depth is still the treatment parameter, --plan is not');
  const text = await runCommand(s, 'apply inkTrap $c1 --depth 20 --plan');
  assert.match(text, /added treatment t\d+ \(inkTrap at n\d+\)/);
});

test('draw --plan shows a created glyph by name with the paths each master would hold', async () => {
  const s = fresh();
  const r = await runCommand(s, 'draw H --plan --json');
  assert.equal(s.font.glyphs.H, undefined, 'H is not created');
  const g = r.diff.glyphs.find((x) => x.glyph === 'H');
  assert.equal(g.change, 'created');
  assert.deepEqual(g.masters.map((m) => m.master), ['Light', 'Bold']);
  assert.ok(g.masters.every((m) => m.paths.added.length > 0));
});

test('the diff format: float noise is not a move, a component offset is, widths and glyph fields are listed', () => {
  const base = { width: 500, paths: [{ id: 'p1', closed: true, points: [{ id: 'n1', x: 0, y: 0, kind: 'node' }, { id: 'n2', x: 100, y: 0, kind: 'node' }] }], components: [{ id: 'c1', base: 'a', transform: [1, 0, 0, 1, 0, 0] }], anchors: [{ name: 'top', x: 50, y: 700 }] };
  const after = {
    width: 520,
    paths: [{ id: 'p1', closed: true, points: [{ id: 'n1', x: 1e-9, y: 0, kind: 'node' }, { id: 'n3', x: 100, y: 10, kind: 'node' }] }],
    components: [{ id: 'c1', base: 'a', transform: [1, 0, 0, 1, 30, 0] }],
    anchors: [{ name: 'top', x: 60, y: 700 }],
  };
  assert.deepEqual(layerDiff(base, after), {
    added: ['n3'], removed: ['n2'],
    components: { moved: [{ id: 'c1', dx: 30, dy: 0 }] },
    anchors: { moved: [{ id: 'top', dx: 10, dy: 0 }] },
    width: { before: 500, after: 520 },
  });
  const d = editDiff({
    before: { a: { name: 'a', layers: { m: base } }, gone: { name: 'gone', layers: {} } },
    after: { a: { name: 'a', unicodes: [97], layers: { m: after } }, gone: undefined },
    masterName: () => 'Regular',
  });
  assert.deepEqual(d.glyphs.map((g) => [g.glyph, g.change, g.fields]), [['a', 'edited', ['unicodes']], ['gone', 'deleted', undefined]]);
  assert.equal(diffText(d), [
    '2 glyphs, 1 master, 0 points moved',
    'a: changed unicodes',
    'a Regular: added n3; removed n2; moved component c1 by (30, 0); moved anchor top by (10, 0); width 500 → 520',
    'gone: deleted',
  ].join('\n'));
});

test('takeFlags takes bare flags only, never a quoted word or one after the why', () => {
  assert.deepEqual(takeFlags('inkTrap $c1 --depth 20 --plan', ['plan', 'json']), { rest: 'inkTrap $c1 --depth 20', found: new Set(['plan']) });
  assert.deepEqual(takeFlags('[{"op":"x","args":{"why":"--plan"}}] --json --plan -- --plan', ['plan', 'json']), { rest: '[{"op":"x","args":{"why":"--plan"}}] -- --plan', found: new Set(['plan', 'json']) });
  assert.deepEqual(takeFlags('moveNodes "--plan"', ['plan']).found, new Set());
});

test('--plan after the -- why is refused, never read as the why while the edit runs', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  const [a] = nodes(s);
  await assert.rejects(runCommand(s, `edit moveNodes ids=${a.id} dx=10 dy=0 -- Nudge --plan`), /--plan goes before the -- why/);
  assert.equal(JSON.stringify(s.font), before);
  assert.equal(s.state.undoStack.length, 0);
  assert.match(s.scriptText(), /^# failed \(person\): edit moveNodes/, 'recorded as a failed line, as other refused lines are');
});

test('the diff reports edits that move no coordinates: order, node types, renames, kerning values', async () => {
  const s = fresh();
  assert.match(await runCommand(s, 'edit reversePath path=p1 --plan'), /n Light: reordered p1/);
  assert.match(await runCommand(s, `edit setStartNode id=${nodes(s)[2].id} --plan`), /n Light: reordered p1/);
  assert.match(await runCommand(s, `edit setNodeType ids=${nodes(s)[2].id} type=smooth --plan`), new RegExp(`${nodes(s)[2].id} corner → (smooth|tangent)`));
  const ren = await runCommand(s, 'edit renameGlyph glyph=o to=oo --plan --json');
  assert.deepEqual(ren.diff.glyphs, [{ glyph: 'oo', change: 'renamed', from: 'o' }]);
  assert.match(await runCommand(s, 'edit setKerningPair first=n second=o value=-20 --plan'), /kerning Light: n o 0 → -20/);
  assert.match(await runCommand(s, `edit moveNodes ids=${nodes(s)[0].id} dx=0 dy=0 --plan`), /^.*\n0 glyphs, 0 masters/, 'a glyph touched but left as it was is not a change');
});

test('apply --plan with nothing to place answers as a plan, with every skipped target, and logs nothing', async () => {
  const s = fresh();
  const r = await runCommand(s, "apply inkTrap 'n / all >> corner[convex]' --depth 30 --plan --json");
  assert.equal(r.planned, true);
  assert.equal(r.wouldApply, false);
  assert.ok(r.diff.skipped.length > 0);
  assert.equal(s.state.log.length, 0);
});

test('review fixes: apply --bake --plan at a junction plans the forced proposal, quoted spacing survives, renames stay apart', async () => {
  const s = fresh();
  // A typed --plan with --propose is refused under the command's own name; a proposal the edit forces is only reported.
  await assert.rejects(runCommand(s, `apply inkTrap 'n / all >> corner[concave][sharp]' --plan --propose`), /apply: --plan shows what the line would do and keeps nothing; --propose keeps it/);
  const forced = s.tools.edit([{ op: 'removeOverlap', args: {} }], { plan: true, propose: true });
  assert.equal(forced.planned, true);
  assert.match(forced.wouldPropose, /removeOverlap always asks for review|asked to propose/);
  assert.deepEqual(takeFlags('edit x --plan -- a  b', ['plan']).rest, 'edit x -- a  b', 'spaces inside a why are kept');
  assert.equal(takeFlags('draw K --skeleton \'{"a":  1}\' --plan', ['plan']).rest, 'draw K --skeleton \'{"a":  1}\'');
  // Renamed away and made again: the new glyph is created, not an edit of the old one.
  const d = editDiff({
    before: { o: { name: 'o', layers: { m: { width: 500, paths: [] } } } },
    after: { o: { name: 'o', layers: { m: { width: 400, paths: [] } } }, oo: { name: 'oo', layers: { m: { width: 500, paths: [] } } } },
    renamed: { o: 'oo' }, masterName: () => 'Regular',
  });
  assert.deepEqual(d.glyphs.map((g) => [g.glyph, g.change]), [['o', 'created'], ['oo', 'renamed']]);
  // A path whose points moved and which was closed is reported both ways; key order is not a change.
  const a = { width: 1, paths: [{ id: 'p1', closed: false, points: [{ id: 'n1', x: 0, y: 0, kind: 'node' }] }] };
  const b = { width: 1, paths: [{ closed: true, id: 'p1', points: [{ y: 5, x: 0, id: 'n1', kind: 'node' }] }] };
  assert.deepEqual(layerDiff(a, b), { moved: [{ id: 'n1', dx: 0, dy: 5 }], paths: { changed: ['p1'] } });
  const c = { width: 1, paths: [{ closed: false, id: 'p1', points: [{ kind: 'node', id: 'n1', x: 0, y: 0 }] }] };
  assert.deepEqual(layerDiff(a, c), {}, 'the same path with its keys in another order is no change');
});
