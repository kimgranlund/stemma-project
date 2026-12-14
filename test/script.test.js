// The session script (src/agent/script.js): every caller's acts as CLI lines, with the view
// lines they read, so a session replays on a fresh session whatever that one shows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glyphsJSON } from './helpers.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { logLines } from '../src/ui/logModel.js';
import { ensureGlyphIds } from '../src/core/ids.js';
import { modelDigest } from '../src/core/digest.js';

const tools = createModelTools(registry);
const fresh = (glyph = 'n') => createSession({ font: createSampleFont(), glyph });
const bold = (s) => s.font.masters.find((m) => m.name === 'Bold').id;
const point = (s, g, master, id) => s.font.glyphs[g].layers[master].paths.flatMap((p) => p.points).find((p) => p.id === id);

/** Replay a script line by line on a session. */
async function replay(session, script) {
  for (const line of script.split('\n')) await runCommand(session, line, { record: false });
}

test('a model edit line names the glyph and master in view, so it replays alone on a session that shows another', async () => {
  const a = fresh();
  a.canvas.setGlyph('o');
  a.canvas.setMaster(bold(a));
  const r = await tools.dispatch(a, 'edit', { steps: [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], why: 'Nudge' });
  assert.equal(r.isError, false, r.content);
  assert.match(r.cli, / --glyph o --master Bold -- Nudge$/);
  const b = fresh(); // shows n in Light
  await runCommand(b, r.cli);
  assert.equal(point(b, 'o', bold(b), 'n2').x, point(a, 'o', bold(a), 'n2').x);
  assert.deepEqual(glyphsJSON(b.font), glyphsJSON(a.font));
});

test('an agent call the caller policy held is marked "# by agent", so the person\'s replay holds it for the same accept', async () => {
  // A threshold of 0 holds every agent edit past nothing, as a large font's would past 20.
  const strict = () => { const font = createSampleFont(); font.settings.agent.reviewThreshold = { glyphs: 0 }; return createSession({ font, glyph: 'n' }); };
  const a = strict();
  const r = await tools.dispatch(a, 'edit', { steps: [{ op: 'removeOverlap', args: {} }], why: 'Remove overlap' });
  assert.match(JSON.parse(r.content).proposal, /^\$p1$/);
  await runCommand(a, 'accept $p1');
  // A tool with no propose of its own that reaches edit (spacing refresh) is held past the threshold too.
  await runCommand(a, 'edit setMetricsKey glyph=o side=left key.glyph=n key.offset=7 -- o follows n');
  const sp = JSON.parse((await tools.dispatch(a, 'spacing', { action: 'refresh', why: 'Refresh' })).content);
  assert.match(sp.proposal ?? '', /^\$p\d+$/, JSON.stringify(sp));
  await runCommand(a, `accept ${sp.proposal}`);
  const script = a.scriptText();
  assert.match(script, /^# by agent\nedit .* -- Remove overlap$/m);
  assert.match(script, /^# by agent\nspacing refresh -- Refresh$/m);
  assert.doesNotMatch(script, /# by agent\nedit setMetricsKey/, 'the person\'s own line is not marked');
  // Replayed by the person, whose own lines would apply directly, each held act is still the proposal its accept names.
  const b = strict();
  await replay(b, script);
  // Each fresh sample font mints its own glyph ids, which a spacing link names.
  const same = (s) => glyphsJSON(s.font).replace(/[0-9A-HJKMNP-TV-Z]{26}/g, 'ID');
  assert.equal(same(b), same(a));
  assert.equal(b.font.glyphs.o.layers['m-light'].paths[0].points.find((q) => q.id === 'n11').x, 87, 'the refresh ran: o follows n plus 7');
  assert.equal(b.state.proposals.size, 0);
  // An agent call its row lets through is not marked, and a mark ends at the next comment, never reaching a later act.
  const c = fresh();
  await tools.dispatch(c, 'edit', { steps: [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], why: 'Nudge' });
  assert.doesNotMatch(c.scriptText(), /# by agent/);
  const d = fresh();
  await replay(d, '# by agent\n# a note\nedit removeOverlap -- Remove overlap');
  assert.equal(d.state.proposals.size, 0, 'the note ended the mark, so the person\'s line applied');
});

test('the script holds every caller: the agent, typed commands, gestures, with the view lines each act reads', async () => {
  const a = fresh();
  // The person looks at o in Bold, selects two points and drags them.
  a.canvas.setGlyph('o');
  a.canvas.setMaster(bold(a));
  a.canvas.setSelection(['n2', 'h3']);
  a.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2', 'h3'], dx: 0, dy: 6 } }], 'Drag');
  // The agent measures "these" (the selection) and edits.
  await tools.dispatch(a, 'measure', { measure: 'length', target: '@selection' });
  await tools.dispatch(a, 'edit', { steps: [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 3, dy: 0 } }], why: 'Agent nudge' });
  // The person goes to v in Light and types a command; then switches the scene.
  a.canvas.setGlyph('v');
  a.canvas.setMaster(a.font.masters[0].id);
  await runCommand(a, 'edit setSidebearings left=55 right=55 -- Space v');
  a.canvas.setScene('line');
  await tools.dispatch(a, 'context', {});

  const script = a.scriptText();
  assert.deepEqual(script.split('\n'), [
    'glyph o',
    'master Bold',
    'select --ids n2,h3',
    'gesture [{"op":"moveNodes","args":{"ids":["n2","h3"],"dx":0,"dy":6}}] -- Drag',
    'measure length @selection',
    'edit [{"op":"nudgeNodes","args":{"ids":["n2"],"dx":3,"dy":0}}] --glyph o --master Bold -- Agent nudge',
    'glyph v',
    'master Light',
    'edit setSidebearings left=55 right=55 -- Space v',
    'scene line',
    'status',
  ]);
  // A fresh session that shows n replays to the same font and the same undo history.
  const b = fresh('n');
  await replay(b, script);
  assert.deepEqual(glyphsJSON(b.font), glyphsJSON(a.font));
  assert.deepEqual(b.tools.history(), a.tools.history());
  assert.equal(b.state.scene, 'line');
  // Each caller's acts can be read alone; the view lines stay, since the acts read them.
  assert.ok(!a.scriptText({ by: 'agent' }).includes('gesture'));
  assert.ok(a.scriptText({ by: 'person' }).includes('gesture'));
});

test('a failed act is a comment in the script, so the script still replays', async () => {
  const a = fresh();
  await assert.rejects(runCommand(a, 'edit moveNodes ids=n999 dx=1 dy=0 -- Nope'), /n999/);
  const r = await tools.dispatch(a, 'edit', { steps: [{ op: 'moveNodes', args: { ids: ['n998'], dx: 1, dy: 0 } }], why: 'Nope' });
  assert.equal(r.isError, true);
  const script = a.scriptText();
  assert.match(script, /^# failed \(person\): edit moveNodes ids=n999/m);
  assert.match(script, /^# failed \(agent\): edit /m);
  await replay(fresh(), script);
});

test('the Log says whose edit it was', async () => {
  const a = fresh();
  await runCommand(a, 'edit nudgeNodes ids=n2 dx=1 dy=0 -- Mine');
  await tools.dispatch(a, 'edit', { steps: [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], why: 'Agent' });
  const lines = logLines(a.state.log).filter((l) => /edit:/.test(l));
  assert.match(lines[0], /^person edit:/);
  assert.match(lines[1], /^agent edit:/);
});

test('glyph, master and select --ids are the view lines, with teaching errors', async () => {
  const s = fresh();
  assert.deepEqual(await runCommand(s, 'glyph o'), { glyph: 'o' });
  assert.deepEqual(await runCommand(s, 'master bold'), { master: 'Bold' });
  assert.deepEqual(await runCommand(s, 'select --ids n2'), { selected: 1 });
  assert.deepEqual([...s.state.selection], ['n2']);
  assert.deepEqual(await runCommand(s, 'select --none'), { selected: 0 });
  await assert.rejects(runCommand(s, 'glyph Q'), /no glyph Q/);
  await assert.rejects(runCommand(s, 'master Black'), /Masters: Light, Bold/);
  await assert.rejects(runCommand(s, 'select --ids n999'), /no n999 in o/);
});

test('a gesture line replays through the same method, with its scope', async () => {
  const a = fresh(), b = fresh();
  a.canvas.setAllMasters(true);
  a.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 2, dy: 0 } }], 'Nudge');
  const line = a.scriptText().split('\n').at(-1);
  assert.equal(line, 'gesture [{"op":"nudgeNodes","args":{"ids":["n2"],"dx":2,"dy":0}}] --all-masters -- Nudge');
  await replay(b, a.scriptText());
  assert.deepEqual(glyphsJSON(b.font), glyphsJSON(a.font));
  assert.deepEqual(b.tools.history(), a.tools.history());
});

test('a "# request:" line brings back the request, so a replay queues the same unknown words', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, '# request: make the spur longer', { record: false });
  await assert.rejects(runCommand(s, 'help spur', { record: false }));
  await assert.rejects(runCommand(s, 'help zorbit', { record: false }));
  assert.deepEqual(s.words.open().map((w) => w.term), ['spur'], 'only words from the request are queued');
  await runCommand(s, '# end of request', { record: false });
  await assert.rejects(runCommand(s, 'help zorbit', { record: false }));
  assert.deepEqual(s.words.open().map((w) => w.term), ['spur', 'zorbit'], 'outside a request, a typed word is queued');
});

test('the Cuts pane\'s Add ink trap: a bare corner id goes as ids, adds one trap, and its line replays', async () => {
  const s = fresh();
  const r = await s.act('apply', { treatment: 'inkTrap', ids: ['n4'] });
  assert.equal(r.traps, 1, 'one trap on the free corner n4');
  const c = fresh();
  for (const line of s.scriptText().split('\n')) await runCommand(c, line, { record: false });
  assert.equal(glyphsJSON(c.font), glyphsJSON(s.font));
});

test('a typed delete, storage free, open --discard or export accept is a note, never a replayable line', async () => {
  const { setup } = await import('./support/files.js');
  const { session, run } = setup();
  await run('save');
  await run('save --as "Spare"');
  const spare = (await run('projects')).find((p) => p.name === 'Spare' || p.familyName === 'Spare' || p.current);
  await run('edit nudgeNodes ids=n2 dx=4 dy=0');
  await run(`open ${(await run('projects')).find((p) => !p.current).id} --discard`);
  await run(`delete ${spare.id} --permanently`);
  await run('storage free');
  const exp = await run('export zip --propose');
  await run(`accept ${exp.proposal ?? [...session.state.exports.keys()][0]}`);
  const lines = session.scriptText().split('\n');
  const live = lines.filter((l) => !l.startsWith('#'));
  for (const bad of [/^open .*--discard/, /^delete /, /^storage free/, /^accept \$/]) assert.ok(!live.some((l) => bad.test(l)), `${bad} must not replay: ${live.join(' | ')}`);
  assert.ok(lines.some((l) => /^# delete .* --permanently \(deletes a project; not replayed\)$/.test(l)));
  assert.ok(lines.some((l) => /^# storage free \(frees storage for good; not replayed\)$/.test(l)));
  assert.ok(lines.some((l) => /^# open .* --discard \(drops unsaved changes; not replayed\)$/.test(l)));
  assert.ok(lines.some((l) => /^# accept \$\S+ \(writes outside the editor; not replayed\)$/.test(l)));
});

test('a change from one split scene to another keeps the focus on the split half, and the script replays it so', async () => {
  const s = fresh();
  await runCommand(s, 'scene split proof');
  await runCommand(s, 'scene focus split');
  await runCommand(s, 'edit nudgeNodes ids=n2 dx=1 dy=0');
  s.canvas.setSplit('grid'); // another split scene: the focus stays on the split half
  s.canvas.setFocus('main');
  s.canvas.setScene('line'); // the main half changes; the split stays grid
  await runCommand(s, 'edit nudgeNodes ids=n2 dx=1 dy=0');
  const c = fresh();
  for (const line of s.scriptText().split('\n')) await runCommand(c, line, { record: false });
  assert.deepEqual([c.state.scene, c.state.split, c.state.focus], [s.state.scene, s.state.split, s.state.focus]);
  assert.deepEqual([s.state.scene, s.state.split, s.state.focus], ['line', 'grid', 'main']);
});

// S4 (one kernel): a canvas gesture and the agent's edit with the same steps reach the same font and the
// same one-step undo history, and each one's script line replays to that font on a fresh session.
test('a gesture and an agent edit with the same steps give the same font, and both lines replay to it', async () => {
  const cases = [
    [{ op: 'moveNodes', args: { ids: ['n2', 'h3'], dx: 7, dy: -3 } }],
    [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 2, dy: 0 } }, { op: 'moveNodes', args: { ids: ['h3'], dx: 0, dy: 5 } }],
    [{ op: 'setNodeType', args: { ids: ['n2'], type: 'corner' } }],
  ];
  for (const steps of cases) {
    const viaCanvas = fresh('o');
    viaCanvas.canvas.setMaster(bold(viaCanvas));
    viaCanvas.canvas.commitSteps(steps, 'Drag');
    const viaAgent = fresh('o');
    viaAgent.canvas.setMaster(bold(viaAgent));
    const r = await tools.dispatch(viaAgent, 'edit', { steps, why: 'Drag' });
    assert.equal(r.isError, false, r.content);
    assert.notDeepEqual(glyphsJSON(viaCanvas.font), glyphsJSON(fresh('o').font), `${steps[0].op} changed nothing`);
    assert.deepEqual(glyphsJSON(viaCanvas.font), glyphsJSON(viaAgent.font), `${steps[0].op}: the two surfaces disagree`);
    assert.deepEqual(viaCanvas.tools.history(), viaAgent.tools.history(), `${steps[0].op}: the two undo histories differ`);
    assert.equal(viaCanvas.tools.history().undo.length, 1);
    for (const source of [viaCanvas, viaAgent]) {
      const b = fresh();
      await replay(b, source.scriptText());
      assert.deepEqual(glyphsJSON(b.font), glyphsJSON(viaCanvas.font), `${steps[0].op}: a replayed script differs`);
    }
  }
});

test('a created glyph keeps its id on replay: the script names the id it minted, and replay reuses it', async () => {
  // Every session starts from the same saved font, ids and all, as a project reopened from disk does.
  const saved = createSampleFont();
  ensureGlyphIds(saved);
  const fromSaved = () => createSession({ font: structuredClone(saved), glyph: 'n' });
  const a = fromSaved();
  const r = await tools.dispatch(a, 'edit', { steps: [{ op: 'createGlyph', args: { glyph: 'K' } }], why: 'Add K' });
  assert.equal(r.isError, false, r.content);
  await runCommand(a, 'edit createGlyph glyph=L');
  const live = a.scriptText();
  const idLines = live.split('\n').filter((l) => l.startsWith('# ids '));
  assert.deepEqual(idLines, [`# ids K=${a.font.glyphs.K.id}`, `# ids L=${a.font.glyphs.L.id}`]);
  // Each "# ids" line sits right before the act that minted its ids.
  const lines = live.split('\n');
  assert.match(lines[lines.indexOf(idLines[1]) + 1], /^edit createGlyph glyph=L/);

  const b = fromSaved();
  await replay(b, live);
  assert.equal(b.font.glyphs.K.id, a.font.glyphs.K.id);
  assert.equal(b.font.glyphs.L.id, a.font.glyphs.L.id);
  assert.equal(await modelDigest(b.font), await modelDigest(a.font));

  // Replayed with record on, the replay's own script names the same ids, so it replays again.
  const c = fromSaved();
  for (const line of live.split('\n')) await runCommand(c, line);
  assert.deepEqual(c.scriptText().split('\n').filter((l) => l.startsWith('# ids ')), idLines);

  // The control: without its "# ids" lines the script replays with fresh ids, and the models differ.
  const d = fromSaved();
  await replay(d, lines.filter((l) => !l.startsWith('# ids ')).join('\n'));
  assert.ok(d.font.glyphs.K.id && d.font.glyphs.K.id !== a.font.glyphs.K.id);
  assert.notEqual(await modelDigest(d.font), await modelDigest(a.font));
});

test('a queued id another glyph already holds is not reused, and a "# ids" line is spent by the act after it', async () => {
  const a = fresh();
  const nId = a.font.glyphs.n.id;
  await runCommand(a, `# ids K=${nId}`);
  await runCommand(a, 'edit createGlyph glyph=K');
  assert.ok(a.font.glyphs.K.id && a.font.glyphs.K.id !== nId, 'n keeps its id and K gets a new one');
  // A line queued for an act that creates nothing is gone before the next act that does.
  const spare = '01JF0000000000000000000000';
  await runCommand(a, `# ids L=${spare}`);
  await runCommand(a, 'glyph o');
  await runCommand(a, 'edit createGlyph glyph=L');
  assert.notEqual(a.font.glyphs.L.id, spare);
});

test('a replay that does not record spends each "# ids" line and each minted id with its act', async () => {
  const saved = createSampleFont();
  ensureGlyphIds(saved);
  const s = createSession({ font: structuredClone(saved), glyph: 'n' });
  // Unrecorded, as evals replay recorded runs: the queued L is spent by "glyph o", the act after it.
  const spare = '01JF0000000000000000000000';
  await replay(s, `# ids L=${spare}\nglyph o\nedit createGlyph glyph=L`);
  assert.notEqual(s.font.glyphs.L.id, spare);
  // The ids that unrecorded replay minted never reach the next recorded act's line.
  await replay(s, 'edit createGlyph glyph=K');
  await runCommand(s, 'glyph n');
  assert.ok(!s.scriptText().includes('# ids'), s.scriptText());
});

test('the recorder keeps a failed act\'s ids ahead of its "# failed" line, and reads "# ids" pairs one by one', async () => {
  const { scriptRecorder } = await import('../src/agent/script.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const state = { ...s.state, script: [], selection: new Set(), font: s.font };
  const rec = scriptRecorder(state, { masterName: () => 'Light' });
  const id = rec.mint('K', new Set());
  rec.record('edit createGlyph glyph=K | stage', { error: 'stage failed' });
  assert.deepEqual(state.script.map((e) => e.line), [`# ids K=${id}`, 'edit createGlyph glyph=K | stage']);
  assert.equal(state.script[1].error, 'stage failed');

  // Pairs: a malformed one drops only itself; a name may hold "=" or ","; ids read in any case.
  const A = '01JF00000000000000000000AA', B = '01JF00000000000000000000BB';
  rec.queueIds(`K=nope, L=${A}, a=b=${B.toLowerCase()}, x,y=${A}`);
  const got = ['K', 'L', 'a=b', 'x,y'].map((n) => rec.mint(n, new Set()));
  assert.notEqual(got[0], 'nope');
  assert.deepEqual(got.slice(1), [A, B, A]);
});

test('modelDigest sorts keys inside objects but keeps the glyph order', async () => {
  const font = { glyphs: { b: { id: 1, name: 'b' }, a: { name: 'a', id: 2 } }, meta: { x: { glyphs: { q: 1, p: 2 } } } };
  const same = { meta: { x: { glyphs: { p: 2, q: 1 } } }, glyphs: { b: { name: 'b', id: 1 }, a: { id: 2, name: 'a' } } };
  const reordered = { ...font, glyphs: { a: font.glyphs.a, b: font.glyphs.b } };
  assert.equal(await modelDigest(font), await modelDigest(same));
  assert.notEqual(await modelDigest(font), await modelDigest(reordered));
});

test('a pipeline that creates a glyph keeps its ids with the pipeline line, and a record with no line spends its ids', async () => {
  const saved = createSampleFont();
  ensureGlyphIds(saved);
  const a = createSession({ font: structuredClone(saved), glyph: 'n' });
  await runCommand(a, 'edit createGlyph glyph=K | check');
  const lines = a.scriptText().split('\n');
  const at = lines.indexOf(`# ids K=${a.font.glyphs.K.id}`);
  assert.ok(at >= 0, a.scriptText());
  assert.equal(lines[at + 1], 'edit createGlyph glyph=K | check');
  const b = createSession({ font: structuredClone(saved), glyph: 'n' });
  await replay(b, a.scriptText());
  assert.equal(b.font.glyphs.K.id, a.font.glyphs.K.id);

  // The recorder drains on a record with no line, so those ids never reach the next line.
  const { scriptRecorder } = await import('../src/agent/script.js');
  const state = { ...a.state, script: [], selection: new Set(), font: a.font };
  const rec = scriptRecorder(state, { masterName: () => 'Light' });
  rec.mint('Q', new Set());
  rec.record(null);
  rec.record('glyph n');
  assert.ok(!state.script.some((e) => e.line.startsWith('# ids')));
  // It spends a queued id too.
  const queuedId = '01JF00000000000000000000QQ';
  rec.queueIds(`Q=${queuedId}`);
  rec.record(null);
  assert.notEqual(rec.mint('Q', new Set()), queuedId);
});
