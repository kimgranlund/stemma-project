// Problems and diagnostics (docs/design/problems-and-diagnostics.md): the
// buffer, redaction, the report and its schema, the GitHub link, the capture
// hooks and the worker pool's error reports. The fixture cases are numbered
// as in the spec's "Fixture as test cases".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDiagnostics, fileFailureEntry } from '../src/diag/capture.js';
import { redactOutline, redactText, redactResult, redactValue } from '../src/diag/redact.js';
import { buildReport, issueText, issueUrl, exportFileName, noticeText, logLine, defaultTitle, MAX_URL } from '../src/diag/report.js';
import { reportSchema } from '../src/diag/reportSchema.js';
import { installGlobalCapture } from '../src/diag/hooks.js';
import { validate } from '../src/core/schema.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createWorkerPool } from '../src/workers/pool.js';
import { handleTask } from '../src/workers/tasks.js';
import { TABS } from '../src/ui/layout.js';

const clock = (t = Date.UTC(2026, 11, 11, 22, 14, 0)) => { const c = () => t; c.tick = (ms) => { t += ms; }; return c; };
const KEY = 'sk-ant-api03-AbCdEf1234567890_xyz';
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------------------------------------------------------------- the buffer

test('repeats merge inside the window and start a new entry after it', () => {
  const now = clock();
  const d = createDiagnostics({ now });
  d.record({ source: 'render', message: 'NaN in path data' });
  now.tick(59_900);
  d.record({ source: 'render', message: 'NaN in path data' });
  assert.equal(d.all().length, 1);
  assert.equal(d.all()[0].count, 2);
  now.tick(60_100);
  d.record({ source: 'render', message: 'NaN in path data' });
  assert.equal(d.all().length, 2, 'a repeat after 60 s is a new entry');
  // Same message, other source or level: not merged.
  d.record({ source: 'page', message: 'NaN in path data' });
  d.record({ source: 'page', level: 'warn', message: 'NaN in path data' });
  assert.equal(d.all().length, 4);
});

test('case 4: a storm of 38 repeats is one entry counting 38, and the bell counts every one', () => {
  const now = clock();
  const d = createDiagnostics({ now });
  for (let i = 0; i < 38; i++) { d.record({ source: 'render', message: 'render: NaN in path data at n/Bold/p2/n14' }); now.tick(250); }
  d.record({ source: 'page', message: 'RangeError: Maximum call stack size exceeded' });
  assert.equal(d.all().length, 2);
  assert.equal(d.all()[0].count, 38);
  assert.equal(d.unseen(), 39);
  assert.equal(noticeText(39, { seconds: 10 }), '39 errors in 10 s');
  assert.equal(noticeText(1, { latest: 'Only one\nsecond line' }), 'Only one');
});

test('the ring keeps the newest 200, warnings never count as unseen, and Clear list keeps everything for Export all', () => {
  const now = clock();
  const d = createDiagnostics({ now });
  for (let i = 0; i < 205; i++) { d.record({ source: 'page', message: `error ${i}` }); now.tick(1); }
  assert.equal(d.all().length, 200);
  assert.equal(d.all()[0].message, 'error 5');
  d.markSeen();
  d.record({ source: 'gateway', level: 'warn', message: 'commands only' });
  assert.equal(d.unseen(), 0, 'a warning does not ring the bell');
  now.tick(5);
  d.clearView();
  assert.equal(d.view().length, 0);
  assert.equal(d.hidden(), 200);
  assert.equal(d.all().length, 200, 'a clear leaves the buffer as it was');
  now.tick(5);
  d.record({ source: 'page', message: 'error 204' }); // a repeat after the clear shows again
  assert.equal(d.view().length, 1);
  assert.equal(d.view()[0].count, 2);
});

test('subscribers hear once per burst of records', async () => {
  const d = createDiagnostics({ now: clock() });
  let calls = 0;
  d.subscribe(() => calls++);
  for (let i = 0; i < 10; i++) d.record({ message: 'x' });
  await tick();
  assert.equal(calls, 1);
});

// ---------------------------------------------------------------- redaction

test('redaction removes the key, disk paths and outline coordinates, and leaves ordinary text alone', () => {
  assert.equal(redactText(`key ${KEY} here`), 'key [key removed] here');
  assert.equal(redactText('x-api-key: abc123def'), 'x-api-key: [key removed]');
  assert.equal(redactText('ANTHROPIC_API_KEY=abc123'), 'ANTHROPIC_API_KEY=[key removed]');
  assert.equal(redactText('at /Users/kim/fonts/Test.ufo/glyphs/n.glif'), 'at [path]');
  assert.equal(redactText('C:\\Users\\kim\\font.glyphs'), '[path]');
  assert.equal(redactText('file:///home/kim/x.json'), '[path]');
  // Negative control: app URLs, ids and short numbers stay.
  const plain = 'at draw (http://localhost:5173/src/agent/session.js:423:13) n/Bold/p2/n14 moved [12, 3]';
  assert.equal(redactText(plain), plain);
  assert.equal(redactResult(plain), plain);
  // Tool results are JSON text (modelTools serialize()): parsed and walked.
  const inspect = JSON.stringify({ glyph: 'n', paths: [{ id: 'p1', points: [{ id: 'n2', x: 60, y: 0 }, { id: 'n3', x: 160, y: 0 }, { id: 'n4', x: 160, y: 500 }] }], widths: [560, 600] });
  const out = JSON.parse(redactResult(inspect));
  assert.equal(out.paths[0].points, '[3 points]');
  assert.deepEqual(out.widths, [560, 600], 'one pair of numbers is not an outline');
  assert.equal(redactValue({ pts: [[1, 2], [3, 4]] }).pts, '[2 points]');
  // Cut JSON (serialize() cuts long results) falls back to patterns.
  const cut = `${inspect.slice(0, 70)}{"id":"n9","x":1,"y":2},{"id":"n10","x":3,"y":4}… [[1,2],[3,4],[5,6]] [cut at 6000]`;
  const r = redactResult(cut);
  assert.ok(!/"x":1/.test(r) && !/\[5,6\]/.test(r), r);
});

test('every form of point the agent writes is counted out of the report and the issue text (#1089)', () => {
  const forms = {
    'per master': '[[{"Light":7120,"Bold":7155},0],[{"Light":7160,"Bold":"stem*7.95"},7700]]',
    'with a kind': '[[0,7168,"o"],[7110,7180,"smooth"],[7120,0]]',
    'a skeleton': '[["stem/72","H"],["W - stem*0.72","-os","o"]]',
    'names and functions of its own': '[["max(stem, W - 7123)",0],["inset + 7117","H"],["s2",7155]]',
    'numbers in quotes': '[["7162.5","0"],["0","7100.5"],["71e2","0"]]',
    'a name with brackets': '[[{"Light [v2]":7120,"Bold":7155},0],[{"Light [v2]":7160,"Bold":7195},7700]]',
    'x and y per master': '[{"x":{"Light":7111,"Bold":7122},"y":7133,"kind":"node"},{"id":"n2","x":7144,"y":"H*0.72"}]',
  };
  for (const [name, points] of Object.entries(forms)) {
    const call = `{"points":${points}}`, now = clock();
    const texts = { result: call, 'cut after a run': `${call.slice(0, -1)},"next":[`, 'cut in a point': `${call.slice(0, -2)},${points.slice(1, 9)}`, 'in a string': JSON.stringify({ cli: `draw ${call}` }) };
    for (const [how, text] of Object.entries(texts)) {
      const d = createDiagnostics({ now });
      d.record({ source: 'tool', message: `refused ${text}`, detail: text, stack: `Error: refused ${text}\n    at x.js:1:2` });
      assert.doesNotMatch(d.all()[0].stack[0], /7\d\d\d/, 'gone from the stack as it is recorded');
      d.chat.user('draw it');
      d.chat.tool({ cli: `draw ${text}`, isError: true, result: text });
      const turns = [...d.chat.turns, { at: now(), user: text, reply: text, error: text, calls: [] }];
      const report = buildReport({ entries: d.all(), turns, script: `draw ${text} -- why`, log: [{ tool: 'find', selector: text }, { tool: 'edit', steps: [], why: text }], title: text, details: text, expected: text, now: now() });
      for (const [where, said] of [['report', JSON.stringify(report)], ['issue', issueText(report)]]) {
        assert.doesNotMatch(said, /7\d\d\d|\.72|\/72|\.95/, `${name}, ${how}, ${where}`);
        assert.match(said, /\[[23] points\]/, `${name}, ${how}, ${where}: a count in its place`);
      }
      assert.match(JSON.stringify(buildReport({ turns, outlines: true, now: now() }).chat.turns.at(-1).user), /7\d\d\d|\/72/, 'kept when outlines are asked for');
    }
  }
  // Cut anywhere from the second point on, none of it is left.
  for (const [name, points] of Object.entries(forms)) {
    const second = points.search(/[\]}],[[{]/) + 3;
    for (let at = second; at < points.length; at++) for (const end of ['', '…[cut]', '… [cut at 6000]']) assert.doesNotMatch(redactResult(`{"points":${points.slice(0, at)}${end}`), /7\d\d\d|\.72|\/72|\.95/, `${name} cut at ${at}`);
  }
  // An edit too long for its line loses its points before it is cut.
  for (let n = 30; n < 60; n++) {
    const points = Array.from({ length: n }, (_, i) => [{ Light: 7000 + i, Bold: 7200 + i }, 7400 + i, 'smooth']);
    const [op] = buildReport({ log: [{ tool: 'edit', steps: [{ op: 'addPath', args: { points } }], why: 'x'.repeat(2000) }], now: 0 }).ops;
    assert.match(op, new RegExp(`\\[${n} points\\].*…\\[cut\\]$`));
    assert.doesNotMatch(op, /7\d\d\d/);
  }
  for (const x of ['62.5', '8e1', '.5', '-3', '40']) assert.equal(redactResult(JSON.stringify({ p: [[x, '0'], [x, 'H']] })), '{"p":"[2 points]"}', x);
  assert.equal(redactOutline('at [[{"The \\"new\\" {1}":20,"Bold":7155},0],[3,4]]'), 'at [[2 points]]');
  const quoted = { points: [[{ 'The "new" [2]': 7120, Bold: 7155 }, 0], [3, 4]] };
  assert.doesNotMatch(redactOutline(JSON.stringify({ cli: JSON.stringify(quoted) })), /7\d\d\d/, 'a quoted name, in JSON kept inside a string');
  // A string ends in one place only, so many masters, escaped, cost no more than their length. This took seconds.
  const wide = [0, 1, 2].map((i) => Object.fromEntries(Array.from({ length: 24 }, (_, k) => [`Master ${k}`, 20 + i + k])));
  for (const tail of ['', '!']) {
    let line = JSON.stringify({ points: [[80, 0], [80, 350]], widths: wide, at: wide.map((x) => [x, 0]) }).replace(/\]\]\}$/, `]${tail}]}`);
    for (let level = 0; level < 3; level++, line = JSON.stringify({ steps: line })) {
      const from = performance.now();
      redactOutline(line);
      assert.ok(performance.now() - from < 500, `escaped ${level} times`);
    }
  }
  assert.equal(redactOutline('at [1,2],["st…[cut] and then'), 'at [1 points]…[cut] and then', 'what follows a cut stays');
  const kept = 'say \\"a\\" and \\\\"b\\\\\\" [1,2] \\\\\\\\" \\\\';
  assert.equal(redactOutline(kept), kept, 'every backslash and quote that is not in a run stays');
  assert.equal(redactResult('refused {"x":1,"y":2},{"x":3,"y":4}, {"glyph":"n"} is off the grid'), 'refused [2 points], {"glyph":"n"} is off the grid', 'the words after a run stay');
  // Pairs that are no points stay, and so does one that shares its names with a skeleton's measures.
  for (const kept of ['{"pairs":[["T","o"],["A","V"]]}', '{"pairs":[["H","W"],["W","H"]]}', '{"pairs":[["one.ss01","n1"],["alef-ar","a-cy"]]}', '{"pairs":[["1","H"],["-","7"]]}', '{"sides":[["n/Light/p1/n3","n/Light/p1/n4"],["n/Light/n8","n/Light/p2/n9"]]}', '{"at":[[{},1],[{},2]]}', '{"point":[1,2]}']) for (const text of [kept, `kern ${kept}`]) assert.equal(redactResult(text), text);
});

test('case 5: no report holds the key, a coordinate from a tool result, or a disk path, whichever group it came in', () => {
  const now = clock();
  const d = createDiagnostics({ now });
  const pointsJSON = JSON.stringify({ points: [{ x: 11.5, y: 22.5 }, { x: 33.5, y: 44.5 }] });
  d.record({ source: 'tool', message: `inspect failed for ${KEY}`, detail: pointsJSON, stack: 'at /Users/kim/stemma/src/x.js:1' });
  d.chat.user(`use my key ${KEY}`);
  d.chat.tool({ cli: 'inspect --full', isError: false });
  d.chat.tool({ cli: 'measure x', isError: true, result: pointsJSON });
  const report = buildReport({
    entries: d.all(), turns: d.chat.turns, script: `edit [] -- ${KEY}`,
    log: [{ tool: 'find', selector: `/home/kim/${KEY}` }],
    env: { browser: 'Chrome 143, macOS', theme: 'dark', window: '1280×800', workers: 3, gateway: KEY },
    context: { project: '/Users/kim/Test', glyph: 'n', master: 'Bold' }, now: now(),
  });
  const json = JSON.stringify(report);
  assert.ok(!json.includes('sk-ant-'), 'no key');
  assert.ok(!/11\.5|44\.5/.test(json), 'no coordinates');
  assert.ok(!/\/Users\/|\/home\//.test(json), 'no disk paths');
  assert.ok(json.includes('[key removed]') && json.includes('[2 points]') && json.includes('[path]'), 'and each was replaced, not dropped');
});

test('outlines in edit inputs: reduced to counts by default, kept only when asked, never in the issue text or link', () => {
  const now = clock();
  const d = createDiagnostics({ now });
  const edit = 'edit [{"op":"addPath","args":{"points":[[1234,5678],[2345,6789],[3456,7890]]}}] -- a box';
  const gesture = { tool: 'gesture', label: 'drag', steps: [{ op: 'moveNodes', args: { nodes: [{ id: 'n1', x: 1111, y: 2222 }, { id: 'n2', x: 3333, y: 4444 }] } }] };
  const at = d.chat.tool({ cli: edit, isError: true, result: 'failed' });
  d.record({ source: 'tool', message: 'failed', cli: edit, ...at });
  const base = { entries: d.all(), turns: d.chat.turns, script: edit, log: [gesture], now: now() };
  const coords = /1234|6789|1111|4444/;

  const plain = buildReport(base);
  assert.ok(!coords.test(JSON.stringify(plain)), 'no coordinate in the default report');
  assert.ok(plain.script.includes('[3 points]') && plain.ops[0].includes('[2 points]'), 'replaced by counts, not dropped');
  assert.ok(plain.redacted.some((x) => /edit inputs/.test(x)), 'redacted says so');
  assert.deepEqual(validate(reportSchema, plain, "report"), [], 'the default report passes the schema');

  // Negative control: with outlines the same inputs keep their points, so the regex above can bite.
  const full = buildReport({ ...base, outlines: true });
  assert.ok(full.script.includes('[1234,5678]') && /1111/.test(full.ops[0]) && /1234/.test(full.chat.turns[0].calls[0].cli), 'kept when asked');
  assert.ok(!full.redacted.some((x) => /edit inputs/.test(x)));
  assert.deepEqual(validate(reportSchema, full, "report"), []);

  // The issue text and link never carry them, even from a report that includes outlines.
  assert.ok(!coords.test(issueText(full)), 'no coordinate in the issue text');
  assert.ok(!coords.test(decodeURIComponent(issueUrl(full).replace(/\+/g, ' '))), 'no coordinate in the link');
  assert.ok(issueText(full).includes('[3 points]'));
});

// ---------------------------------------------------------------- the report

test('case 1: the draw `kim` turn, with the real messages, becomes a report that passes the schema', async () => {
  const now = clock();
  const d = createDiagnostics({ now });
  const session = createSession({ font: createSampleFont() });
  const lines = ['draw k', 'draw i', 'help draw',
    `draw m --skeleton '{"case":"lower","width":"W*1.5","strokes":[{"points":[["stem/2",0],["stem/2","xh"]],"width":"stem","cap":"butt"}]}'`,
    'bogus'];
  d.chat.user('draw `kim`');
  // As the chat panel does for each call: note the call in the turn, and record a failure.
  for (const line of lines) {
    now.tick(1000);
    try { await runCommand(session, line); d.chat.tool({ cli: line, isError: false }); }
    catch (err) { const at = d.chat.tool({ cli: line, isError: true, result: err.message }); d.record({ source: 'tool', message: err.message, cli: line, ...at }); }
  }
  assert.equal(d.all().length, 2);
  assert.match(d.all()[0].message, /^draw: skeleton\.width defines W/);
  assert.deepEqual([d.all()[0].turn, d.all()[0].call], [1, 4]);
  const r = buildReport({ entries: d.all(), turns: d.chat.turns, script: lines.join('\n'), log: session.state.log, now: now(),
    env: { browser: 'Chrome 143, macOS', theme: 'dark', window: '1280×800', workers: 3, gateway: 'replay' },
    context: { project: 'Stemma Test', scene: 'Letter', glyph: 'n', master: 'Bold' }, app: { name: 'Stemma prototype', version: '0.1.0', page: 'http://localhost:5173/' } });
  assert.deepEqual(validate(reportSchema, r, 'report'), []);
  assert.equal(r.chat.turns[0].calls.length, 5);
  assert.equal(r.chat.turns[0].calls.filter((c) => !c.ok).length, 2);
  assert.equal(r.script.split('\n').length, 5);
  assert.ok(r.ops.some((l) => l.startsWith('draw k')), 'the session log reads as commands');
  assert.equal(r.title, defaultTitle(d.all()));
  // Include toggles drop whole groups; only keeps the picked errors.
  const slim = buildReport({ entries: d.all(), turns: d.chat.turns, include: { chat: false, ops: false, env: false }, only: [d.all()[1].id], now: now() });
  assert.deepEqual(Object.keys(slim), ['schema', 'kind', 'createdAt', 'title', 'errors', 'redacted']);
  assert.equal(slim.errors.length, 1);
  assert.deepEqual(validate(reportSchema, slim, 'report'), []);
});

test('the schema uses only keywords the validator checks, and refuses a report that breaks it', () => {
  const CHECKED = new Set(['type', 'enum', 'const', 'required', 'properties', 'additionalProperties', 'items', 'minimum', 'maximum', 'minItems', 'anyOf', 'description', 'examples']);
  const walk = (s, path) => {
    for (const [k, v] of Object.entries(s)) {
      assert.ok(CHECKED.has(k), `${path}.${k} is a keyword src/core/schema.js ignores`);
      if (k === 'properties') for (const [p, sub] of Object.entries(v)) walk(sub, `${path}.${p}`);
      if (k === 'items') walk(v, `${path}[]`);
      if (k === 'anyOf') v.forEach((sub, i) => walk(sub, `${path}|${i}`));
    }
  };
  walk(reportSchema, 'schema');
  // Negative controls: each of these must fail.
  const ok = buildReport({ entries: [], now: 0 });
  assert.deepEqual(validate(reportSchema, ok, 'report'), []);
  assert.notDeepEqual(validate(reportSchema, { ...ok, schema: 'stemma.report/2' }, 'report'), []);
  const { title, ...noTitle } = ok;
  assert.notDeepEqual(validate(reportSchema, noTitle, 'report'), []);
  assert.notDeepEqual(validate(reportSchema, { ...ok, errors: [{ id: 'd1', at: 'x', source: 'elsewhere', level: 'error', message: 'm' }] }, 'report'), []);
  assert.notDeepEqual(validate(reportSchema, { ...ok, extra: 1 }, 'report'), []);
});

test('case 7: the GitHub link stays under the limit, even for a full buffer and a very long expectation', () => {
  const now = clock();
  const d = createDiagnostics({ now });
  for (let i = 0; i < 200; i++) { d.record({ source: 'page', message: `TypeError: something ${i} went wrong in a long place`, stack: 'at f (http://localhost:5173/src/app.js:1:1)' }); now.tick(1); }
  const r = buildReport({ entries: d.all(), script: 'draw k\n'.repeat(400), expected: 'line\n'.repeat(2000), now: now() });
  const url = issueUrl(r);
  assert.ok(url.length <= MAX_URL, `${url.length}`);
  const q = new URL(url).searchParams;
  assert.equal(q.get('labels'), 'bug'); // the bug kind's labels (src/diag/ticketKinds.json), as its GitHub form gives
  assert.ok(q.get('title').length > 0);
  assert.ok(q.get('body').includes('Paste the JSON'));
  // A small report keeps everything.
  const small = buildReport({ entries: d.all().slice(-2), script: 'draw k', expected: 'k drawn', now: now() });
  const body = new URL(issueUrl(small)).searchParams.get('body');
  assert.equal(body, issueText(small));
  assert.match(body, /### Expected\nk drawn/);
});

test('log entries read as commands, and the export file is named by the local time', () => {
  assert.equal(logLine({ tool: 'gesture', label: 'Move', steps: [{ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }] }), 'edit [{"op":"moveNodes","args":{"ids":["n2"],"dx":1,"dy":0}}] -- Move');
  assert.equal(logLine({ tool: 'find', selector: 'all / all >> corner' }), 'find all / all >> corner');
  assert.equal(logLine({ tool: 'draw', glyph: 'm', skeleton: 'given' }), "draw m --skeleton '…'");
  assert.equal(exportFileName(new Date(2026, 11, 11, 14, 5)), 'stemma-diagnostics-2026-12-11-1405.json');
});

// ---------------------------------------------------------------- capture hooks

test('page errors and unhandled rejections are recorded; resource load errors are not', () => {
  const handlers = {};
  const win = { addEventListener: (t, f) => { handlers[t] = f; }, removeEventListener: (t) => { delete handlers[t]; } };
  const d = createDiagnostics({ now: clock() });
  const off = installGlobalCapture(d, win);
  handlers.error({ message: 'Uncaught TypeError: x is undefined', error: Object.assign(new TypeError('x is undefined'), { stack: 'TypeError: x is undefined\n at f (http://localhost:5173/src/a.js:1:2)' }) });
  handlers.unhandledrejection({ reason: new Error('nope') });
  handlers.error({}); // an <img> that failed to load: no message, no error
  handlers.error({ message: 'ResizeObserver loop completed with undelivered notifications.', error: null }); // a notice: the size comes in the next frame
  assert.deepEqual(d.all().map((e) => [e.source, e.message]), [['page', 'TypeError: x is undefined'], ['page', 'Unhandled rejection: nope']]);
  assert.ok(d.all()[0].stack.length >= 1);
  off();
  assert.deepEqual(Object.keys(handlers), []);
});

test('case 2: the worker pool reports a failed task and a crashed worker, and the other tasks still finish', async () => {
  const reports = [];
  let crash = null;
  const factory = () => {
    const w = {
      postMessage(msg) {
        const data = structuredClone(msg);
        setTimeout(() => {
          if (data.task.type === 'crash') { crash = w; w.onerror({ message: 'Uncaught RangeError: boom', filename: 'worker.js', lineno: 3, colno: 4 }); return; }
          try { w.onmessage({ data: { id: data.id, ok: true, result: handleTask(data.task) } }); }
          catch (e) { w.onmessage({ data: { id: data.id, ok: false, error: { message: e.message, name: e.name, stack: e.stack } } }); }
        });
      },
      terminate() {},
    };
    return w;
  };
  const pool = createWorkerPool({ size: 2, factory, onError: (e) => reports.push(e) });
  const results = await Promise.allSettled([pool.run({ type: 'ping' }), pool.run({ type: 'nope' }), pool.run({ type: 'crash' }), pool.run({ type: 'ping' })]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'rejected', 'fulfilled']);
  assert.equal(reports.length, 2);
  assert.match(reports[0].message, /Unknown worker task nope/);
  assert.equal(reports[0].task, 'nope');
  assert.ok(reports[0].worker >= 1);
  assert.equal(reports[1].message, 'Uncaught RangeError: boom');
  assert.equal(reports[1].task, 'crash');
  assert.ok(crash);
  // A throwing reporter does not break the pool.
  const quiet = createWorkerPool({ size: 1, factory, onError: () => { throw new Error('reporter'); } });
  await assert.rejects(quiet.run({ type: 'nope' }), /Unknown worker task/);
});

test('the right pane has four tabs, Problems last', () => {
  assert.deepEqual(TABS, ['chat', 'decisions', 'changes', 'problems']);
});

// #486, #491: a File menu action that fails stays in the Problems list, saying what was not read or written.
test('a failed open, save, Save as, link, sync and export each name what was not done and the side that refused', () => {
  const err = (message, extra = {}) => Object.assign(new Error(message), extra);
  const open = fileFailureEntry({ action: 'open', file: 'Broken.otf', error: err('bad magic', { side: 'worker' }) });
  assert.equal(open.message, 'Broken.otf could not be opened: bad magic');
  assert.equal(open.source, 'worker');
  assert.equal(open.level, 'error');
  assert.match(open.detail, /^open; refused by the store worker/);
  // A font's own refusal already names the file.
  assert.equal(fileFailureEntry({ action: 'open', file: 'A.otf', error: err('A.otf could not be opened: short') }).message, 'A.otf could not be opened: short');
  const save = fileFailureEntry({ action: 'save', file: 'Eve', error: err('The browser storage is full', { side: 'worker' }) });
  assert.equal(save.message, 'Eve was not saved: The browser storage is full');
  assert.match(save.detail, /^save; refused by the store worker/);
  const sync = fileFailureEntry({ action: 'save', file: 'Eve', error: err('The folder was moved', { stage: 'sync', folder: 'Eve on disk' }) });
  assert.equal(sync.message, 'Eve was saved in this browser but not synced to Eve on disk: The folder was moved');
  assert.equal(sync.source, 'page');
  assert.equal(fileFailureEntry({ action: 'save as', file: 'Eve Copy', error: err('A project with that name exists') }).message, 'A copy named Eve Copy was not saved: A project with that name exists');
  assert.equal(fileFailureEntry({ action: 'link', file: 'Fonts', error: err('Permission denied', { name: 'NotAllowedError' }) }).message, 'Fonts was not linked for saving: Permission denied');
  assert.equal(fileFailureEntry({ action: 'link', file: 'Fonts', error: err('The folder was moved', { stage: 'sync', folder: 'Fonts' }) }).message, 'Fonts was not linked for saving (the font was saved in this browser): The folder was moved');
  assert.match(fileFailureEntry({ action: 'link', file: 'Fonts', error: err('Permission denied', { name: 'NotAllowedError' }) }).detail, /; NotAllowedError$/);
  const out = fileFailureEntry({ action: 'export', file: 'Variable font (.ttf)', error: err('U places itself', { side: 'worker' }) });
  assert.deepEqual([out.message, out.source, out.detail], ['Variable font (.ttf) was not exported: U places itself', 'worker', 'export; refused by the store worker']);
  const after = fileFailureEntry({ action: 'export', file: 'Variable font (.ttf)', error: err('The folder was moved', { stage: 'sync', exported: 'Eve-VF.ttf' }) });
  assert.equal(after.message, 'Eve-VF.ttf was exported, but the save after it failed: The folder was moved');
  // Each lands in the buffer as an error the bell counts.
  const d = createDiagnostics();
  d.record(save);
  assert.equal(d.view().at(-1).message, save.message);
});
