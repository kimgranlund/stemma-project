import { test } from 'node:test';
import { glyphsJSON } from './helpers.js';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { noGlyph } from '../src/agent/toolOutput.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools, MAX_RESULT_CHARS } from '../src/tools/modelTools.js';

const tools = createModelTools(registry);
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('the tool list comes from the session tools and the registry', () => {
  const defs = tools.definitions();
  assert.deepEqual(defs.map((d) => d.name), ['context', 'metrics', 'uses', 'find', 'inspect', 'measure', 'anatomy', 'edit', 'draw', 'apply', 'check', 'commit', 'history', 'describe', 'project', 'skill', 'writeSkill', 'ask', 'cuts', 'tune', 'interpolate', 'recipes', 'sample', 'kerning', 'spacing', 'landmarks', 'derive', 'reference', 'view', 'words', 'ticket', 'lookupReference', 'command']);
  const s = fresh();
  for (const d of defs) {
    assert.ok(typeof s.tools[d.name] === 'function', `${d.name} is a session tool`);
    assert.equal(d.input_schema.type, 'object');
    assert.equal(d.input_schema.additionalProperties, false, `${d.name} takes no unknown keys`);
    assert.equal(d.eager_input_streaming, true);
    assert.match(d.description, /Effect: (read-only|edits|changes the font|changes the view|proposes a project change|sends nothing)\.$/);
  }
  const edit = defs.find((d) => d.name === 'edit');
  // An op marked agent: 'line' stays out of the model's list; its agent runs it in a command line.
  const hidden = registry.names().filter((n) => registry.get(n)?.agent);
  assert.deepEqual([...hidden].sort(), ['setDrawnOutline', 'setSkeleton', 'setSystem']);
  assert.deepEqual(edit.input_schema.properties.steps.items.properties.op.enum, registry.names().filter((n) => !hidden.includes(n)));
  // A fixed order and fixed text keep the prompt-cache prefix stable.
  assert.equal(JSON.stringify(tools.definitions()), JSON.stringify(defs));
});

test('dispatch validates input and returns teaching errors instead of throwing', async () => {
  const s = fresh();
  const unknown = await tools.dispatch(s, 'delete_everything', {});
  assert.equal(unknown.isError, true);
  assert.match(unknown.content, /Unknown tool .*Tools: context, metrics, uses, find/);
  const missing = await tools.dispatch(s, 'edit', { steps: [{ op: 'insertNode', args: {} }] });
  assert.equal(missing.isError, true);
  assert.match(missing.content, /input\.why is required/);
  const badOp = await tools.dispatch(s, 'edit', { steps: [{ op: 'explode', args: {} }], why: 'x' });
  assert.match(badOp.content, /must be one of/);
  const opError = await tools.dispatch(s, 'edit', { steps: [{ op: 'insertNode', args: { segment: 's7', at: { t: 1.2 } } }], why: 'x' });
  assert.equal(opError.isError, true);
  assert.match(opError.content, /above the maximum 1/);
  assert.equal(glyphsJSON(s.font), glyphsJSON(fresh().font), 'failed calls change nothing');
});

test('a model edit changes the geometry as one undo step labelled with its why', async () => {
  const s = fresh();
  const r = await tools.dispatch(s, 'edit', { steps: [{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], why: 'Add a point in the middle of the shoulder' });
  assert.equal(r.isError, false);
  assert.equal(JSON.parse(r.content).applied, true);
  for (const m of ['m-light', 'm-bold']) assert.equal(s.font.glyphs.n.layers[m].paths[0].points.filter((p) => p.kind === 'node').length, 13);
  assert.deepEqual(s.tools.history().undo, ['Add a point in the middle of the shoulder']);
});

test('every model call has a CLI line that replays to the same font', async () => {
  const calls = [
    ['context', {}],
    ['find', { selector: 'all / all >> corner[concave][turnAngle>=80]' }],
    ['inspect', { target: '$c1' }],
    ['inspect', { target: '$c1', full: true }],
    ['find', { selector: 'n / all >> corner[concave]', name: '$traps' }],
    ['inspect', { target: '$traps' }],
    ['measure', { measure: 'turnAngle', target: 'n7' }],
    ['measure', { measure: 'tension', target: 'o/Bold/p1/s5' }],
    ['measure', { measure: 'faces', target: 's7' }],
    ['metrics', {}],
    ['metrics', { glyphs: ['o', 'v'], master: 'Bold' }],
    ['describe', { name: 'draw' }],
    ['describe', { name: 'skeleton' }],
    ['anatomy', {}],
    ['anatomy', { glyph: 'o', horizontal: true }],
    ['edit', { steps: [{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], why: 'Add a point in the middle of the shoulder' }],
    ['edit', { steps: [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], why: 'Nudge the start right', propose: true }],
    ['check', { proposal: '$p2' }],
    ['commit', { proposal: '$p2' }],
    ['history', { action: 'undo' }],
    ['history', { action: 'redo' }],
    ['describe', { name: 'insertNode' }],
    ['describe', {}],
    ['draw', { glyph: 'K', why: 'Create the letter K' }],
    ['draw', { glyph: 'o', replace: true }],
    ['draw', { glyph: 'J', skeleton: { case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }] }, propose: true }],
    ['draw', {}],
    ['recipes', { recipes: ['n+acutecomb=nacute'], build: true, why: 'Build nacute' }],
  ];
  const a = fresh(), b = fresh();
  for (const [name, input] of calls) {
    const r = await tools.dispatch(a, name, input);
    assert.equal(r.isError, false, `${name}: ${r.content}`);
    const replayed = await runCommand(b, r.cli);
    assert.equal(JSON.stringify(replayed), r.content, `${r.cli} gives the same result`);
  }
  assert.deepEqual(glyphsJSON(a.font), glyphsJSON(b.font));
  assert.deepEqual(a.tools.history(), b.tools.history());
});

test('apply has a CLI spelling that parses back to the same call', async () => {
  const line = tools.cliLine('apply', { treatment: 'inkTrap', target: 'all / all >> corner[concave][turnAngle>=80]', params: { depth: '0.5stem', shape: 'notch' }, mode: 'bake', why: 'Traps on the sharp inside corners' });
  const a = fresh(), b = fresh();
  const r = await tools.dispatch(a, 'apply', { treatment: 'inkTrap', target: 'all / all >> corner[concave][turnAngle>=80]', params: { depth: '0.5stem', shape: 'notch' }, mode: 'bake', why: 'Traps on the sharp inside corners' });
  assert.equal(r.isError, false, r.content);
  const replayed = await runCommand(b, line).then((x) => JSON.stringify(x), (e) => e.message);
  assert.equal(replayed, r.content, line);
  assert.deepEqual(glyphsJSON(a.font), glyphsJSON(b.font));
});

test('long results are cut with a note', async () => {
  const s = fresh();
  await tools.dispatch(s, 'find', { selector: 'all / all >> node' });
  const r = await tools.dispatch(s, 'inspect', { target: '$c1', full: true });
  assert.ok(r.content.length <= 16200);
  if (r.content.length > 16000) assert.match(r.content, /cut at 16000/);
});

// #61: an explicit per-step master scope, the same from the model and from its CLI line.
test('a step scope resolves to the same master ids from the model tool and its CLI replay', async () => {
  const cases = [
    { steps: [{ op: 'setStartNode', glyph: 'n', args: { id: 'n4' } }], masters: [['m-light', 'm-bold']] },
    { steps: [{ op: 'setStartNode', glyph: 'n', master: 'Light', args: { id: 'n4' }, scope: 'this' }], masters: [['m-light']], proposal: true },
    { steps: [{ op: 'nudgeNodes', glyph: 'n', args: { ids: ['n3'], dx: 10, dy: 0 } }], masters: [['m-light']] },
    { steps: [{ op: 'nudgeNodes', glyph: 'n', args: { ids: ['n3'], dx: 10, dy: 0 }, scope: 'all' }], masters: [['m-light', 'm-bold']] },
  ];
  for (const c of cases) {
    const input = { steps: c.steps, why: 'Scope' };
    const a = fresh(), b = fresh();
    const r = await tools.dispatch(a, 'edit', input);
    assert.equal(r.isError, false, r.content);
    const got = JSON.parse(r.content);
    assert.deepEqual(got.masters, c.masters, JSON.stringify(c.steps));
    assert.equal(!!got.proposal, !!c.proposal);
    const replayed = await runCommand(b, tools.cliLine('edit', input));
    assert.deepEqual(replayed.masters, c.masters, 'the CLI line touches the same masters');
    assert.deepEqual(glyphsJSON(a.font), glyphsJSON(b.font));
  }
});

test('a one-master structural repair is a proposal that changes only that master, and undoes in one step', () => {
  const s = fresh();
  const before = s.font.glyphs.n;
  const p = s.tools.edit([{ op: 'setStartNode', glyph: 'n', master: 'Light', args: { id: 'n4' }, scope: 'this' }], { why: 'Fix the Light start' });
  assert.match(p.reason, /one master only; check compatibility/);
  s.tools.commit(p.proposal, { reject: true });
  assert.equal(s.font.glyphs.n, before, 'rejecting it is a no-op');
  const q = s.tools.edit([{ op: 'setStartNode', glyph: 'n', master: 'Light', args: { id: 'n4' }, scope: 'this' }], { why: 'Fix the Light start' });
  s.tools.commit(q.proposal);
  assert.notDeepEqual(s.font.glyphs.n.layers['m-light'], before.layers['m-light']);
  assert.equal(s.font.glyphs.n.layers['m-bold'], before.layers['m-bold'], 'Bold is untouched');
  s.tools.history('undo');
  assert.equal(s.font.glyphs.n, before);
  // The same edit without a scope still runs in every master.
  s.tools.edit([{ op: 'setStartNode', glyph: 'n', args: { id: 'n4' } }], { why: 'Start' });
  assert.notEqual(s.font.glyphs.n.layers['m-bold'], before.layers['m-bold']);
});

test('scope "all" fails whole when a master cannot take the step; scope "this" is refused where it would break the masters', () => {
  const s = fresh();
  // A node only Light has, from a one-master repair.
  const p = s.tools.edit([{ op: 'insertNode', glyph: 'n', master: 'Light', args: { segment: 's7', at: { arc: 0.5 } }, scope: 'this' }], { why: 'Light only' });
  s.tools.commit(p.proposal);
  const ids = new Set(s.font.glyphs.n.layers['m-bold'].paths.flatMap((x) => x.points.map((pt) => pt.id)));
  const extra = s.font.glyphs.n.layers['m-light'].paths.flatMap((x) => x.points).find((pt) => pt.kind === 'node' && !ids.has(pt.id)).id;
  const font = s.font;
  assert.throws(() => s.tools.edit([{ op: 'deleteNodes', glyph: 'n', args: { ids: [extra] }, scope: 'all' }], { why: 'Delete everywhere' }), /in master Bold/);
  assert.equal(s.font, font, 'nothing changed');
  for (const op of [
    { op: 'addComponent', glyph: 'n', args: { base: 'o' } },
    { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's3' }] } },
    { op: 'bakeTreatments', glyph: 'n', args: {} },
  ]) assert.throws(() => s.tools.edit([{ ...op, scope: 'this' }], { why: 'x' }), /scope "this" is for repairing one master/);
  assert.throws(() => s.tools.edit([{ op: 'nudgeNodes', glyph: 'n', args: { ids: ['n3'], dx: 1, dy: 0 }, scope: 'some' }], { why: 'x' }), /scope is "this"/);
});

test('describe() lists every operation in well under the result cap; describe(op) keeps the whole summary', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await createModelTools(registry).dispatch(s, 'describe', {});
  assert.equal(r.isError, false);
  // 15% of the cap is kept free (a quarter until 16 December 2026, Kim's decision), so a new operation fails here before the list is cut.
  assert.ok(r.content.length <= MAX_RESULT_CHARS * 0.85, `describe() is ${r.content.length} characters; keep it under ${MAX_RESULT_CHARS * 0.85}`);
  const all = JSON.parse(r.content);
  const listed = Object.values(all.operations).flat().map((line) => line.split(':')[0]);
  assert.deepEqual(listed.sort(), registry.list().map((o) => o.name).filter((n) => !registry.get(n)?.agent).sort(), 'every operation the model may run is listed once');
  // The list gives the first sentence; describe(<operation>) still gives the whole summary.
  const op = registry.list().find((o) => o.name === 'insertNode');
  assert.equal(all.operations.node.find((l) => l.startsWith('insertNode:')), 'insertNode: Insert a node on a segment without changing its shape.');
  assert.equal(s.tools.describe('insertNode').summary, op.summary);
  assert.match(op.summary, /arc-length midpoint/);
});

test('a glyph the font lacks gets one teaching error: the glyphs it has, capped in a large family, and where to see them all (C2)', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const call of [() => s.tools.cuts('zz'), () => s.tools.anatomy('zz'), () => s.tools.metrics(['zz']), () => s.tools.spacing({ glyphs: 'zz' })]) {
    assert.throws(call, /^Error: No glyph zz\. Glyphs: n, o, v$/);
  }
  const big = { glyphs: Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`g${i}`, {}])) };
  assert.match(noGlyph(big, 'zz').message, /Glyphs: g0, .*g39 and 5 more; context lists them all$/);
});

test('a missing proposal or question names the open ones, or how to make one (C2)', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.throws(() => s.tools.commit('$p9'), /^Error: No open proposal \$p9\. Nothing is open: make one with edit or apply and propose: true\.$/);
  const p = s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], { why: 'Nudge', propose: true });
  assert.throws(() => s.tools.commit('$p9'), new RegExp(`Open proposals: \\${p.proposal}\\.$`));
  assert.throws(() => s.tools.answer('$q9'), /No question is open: ask makes one\.$/);
});

test('the model\'s edit is told where a number that is not finite is, by its input\'s own path (#737)', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  const input = JSON.parse('{"steps":[{"op":"moveNodes","args":{"ids":["n4"],"dx":1e999,"dy":0}}],"why":"Move n4"}');
  const r = await tools.dispatch(s, 'edit', input);
  assert.equal(r.isError, true);
  assert.match(r.content, /^edit: input\.steps\[0\]\.args\.dx must be a finite number, got Infinity/);
  assert.equal(JSON.stringify(s.font), before);
});

test('lookupReference is a read with on-demand examples and a printable, unrecorded spelling', async () => {
  const s = fresh();
  assert.equal(tools.effect('lookupReference'), 'read-only');
  assert.equal(tools.writes('lookupReference'), false);
  const doc = s.tools.describe('lookupreference');
  assert.equal(doc.tool, 'lookupReference');
  assert.equal(tools.checkInput(doc.tool, doc.interpret), null);
  assert.match(doc.phrase, /512 UTF-8 bytes/);
  for (const command of ['help', 'describe', 'man']) {
    const entry = await runCommand(s, command + ' lookupReference', { record: false });
    assert.deepEqual(entry.interpret, doc.interpret);
    assert.equal(entry.phrase, doc.phrase);
  }
  assert.equal(tools.checkInput(doc.tool, doc.search), null);
  assert.equal(tools.checkInput(doc.tool, doc.compare), null);
  assert.match(doc.inspect, /pin.*occurrenceId/);
  assert.match(doc.limits, /3.*10.*4096/);
  assert.deepEqual(JSON.parse(tools.cliLine(doc.tool, doc.search).slice('lookupReference '.length)), doc.search);
  const bad = await tools.dispatch(s, doc.tool, { ...doc.search, PRIVATE_MARKER: 'PRIVATE_MARKER' });
  assert.ok(bad.isError);
  assert.equal(bad.cli, '# lookupReference');
  assert.doesNotMatch(JSON.stringify(bad), /PRIVATE_MARKER/);
  assert.equal(s.scriptText().trim(), '# lookupReference');
  for (const name of ['project', 'view']) {
    const summary = tools.definitions().find(d => d.name === name).description;
    assert.ok(summary.length < s.tools.describe(name).description.length);
  }
});

test('interpret counts UTF-8 bytes before mapping and keeps phrase and typed actions separate', async (t) => {
  const s = fresh();
  const pins = t.mock.getter(s.numerals, 'pins');
  const name = 'lookupReference';
  const phrase = 'Find 2 with sémaphore' + 'é'.repeat(245);
  const input = { action: 'interpret', phrase };
  assert.equal(Buffer.byteLength(phrase), 512);
  assert.equal(tools.checkInput(name, input), null);
  const cli = tools.cliLine(name, input);
  assert.deepEqual(JSON.parse(cli.slice(name.length)), input);
  const result = await tools.dispatch(s, name, input);
  assert.equal(result.isError, false);
  assert.equal(result.cli, '# lookupReference');
  const answer = JSON.parse(result.content);
  assert.equal(answer.request.intent, 'clarify');
  assert.deepEqual(answer.request.span, [12, phrase.length]);
  assert.ok(answer.question);
  assert.deepEqual(await runCommand(s, cli), answer);

  const invalid = [
    { ...input, phrase: phrase + '!' }, { action: 'interpret' }, { ...input, phrase: 2 },
    { ...input, phrase: '  ' }, { ...input, limit: 1 }, { ...input, all: ['specimen:ball-terminal'] },
    { ...input, characters: ['2'] }, { ...input, preview: true }, { ...input, 'sémaphore': true },
    { ...input, snapshot: {} }, { ...input, collection: 'synthetic' }, { ...input, cursor: 'stale' },
    { action: 'search', characters: ['2'], phrase }, { action: 'compare', characters: ['2', '3'], phrase },
    { action: 'inspect', pin: {}, occurrenceId: 'A', phrase },
  ];
  for (const bad of invalid) {
    const refusal = await tools.dispatch(s, name, bad);
    assert.equal(refusal.isError, true);
    assert.equal(refusal.cli, '# lookupReference');
    assert.doesNotMatch(refusal.content, /sémaphore/);
    await assert.rejects(runCommand(s, tools.cliLine(name, bad)), e => !e.message.includes('sémaphore'));
  }
  assert.equal(pins.mock.callCount(), 0, 'a clarification or invalid request must stop before selecting a collection');
  assert.doesNotMatch(JSON.stringify([result, s.scriptText(), s.state.log]), /sémaphore/);
  assert.equal(s.words.size, 0);
  assert.equal(s.tools.history().undo.length, 0);
});
