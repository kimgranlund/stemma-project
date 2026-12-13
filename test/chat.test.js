import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat, httpTransport } from '../src/agent/chat.js';
import { SSEParser, Turn, echo } from '../src/agent/stream.js';
import { turnEvents, toSSE } from './support/sse.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const middle = { steps: [{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], why: 'Add a point in the middle of the shoulder' };
const nodes = (s, m) => s.font.glyphs.n.layers[m].paths[0].points.filter((p) => p.kind === 'node').length;

/** A transport that plays scripted turns and records each request's messages. */
function scripted(turns) {
  const requests = [];
  const transport = async function* (messages) {
    requests.push(structuredClone(messages));
    const t = turns.shift();
    if (!t) throw new Error('no more scripted turns');
    if (t instanceof Error) throw t;
    for (const ev of t) yield ev;
  };
  return { transport, requests };
}

function run(turns, session = fresh()) {
  const { transport, requests } = scripted(turns);
  const events = [];
  const chat = createChat({ session, transport, onEvent: (e) => events.push(e) });
  return { chat, session, requests, events };
}

test('a tool call runs against the session and the answer completes the turn', async () => {
  const { chat, session, requests, events } = run([
    turnEvents([{ type: 'text', text: 'Adding it.' }, { type: 'tool_use', id: 'tu1', name: 'edit', input: middle }], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'Done.' }]),
  ]);
  assert.equal(await chat.send('add a point in the middle of the shoulder'), true);
  assert.equal(nodes(session, 'm-light'), 13);
  assert.equal(nodes(session, 'm-bold'), 13);
  // The second request carries the assistant turn and one user message holding the tool result.
  const second = requests[1];
  assert.equal(second.length, 3);
  assert.equal(second[1].content[1].type, 'tool_use');
  assert.equal(second[2].content[0].type, 'tool_result');
  assert.equal(second[2].content[0].tool_use_id, 'tu1');
  assert.equal(JSON.parse(second[2].content[0].content).applied, true);
  assert.equal(chat.messages.length, 4);
  assert.equal(events.filter((e) => e.type === 'delta').map((e) => e.text).join(''), 'Adding it.Done.');
  assert.equal(events.at(-1).type, 'complete');
  assert.match(chat.script(), /^# request: add a point in the middle of the shoulder\nglyph n\nmaster Light\nedit \[\{"op":"insertNode".* --glyph n --master Light -- Add a point in the middle of the shoulder\n# end of request$/);
});

test('history is append-only: each request starts with the last one unchanged', async () => {
  const { chat, requests } = run([
    turnEvents([{ type: 'thinking', thinking: 'Reading the context.' }, { type: 'tool_use', id: 'tu1', name: 'context', input: {} }], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'n in Light.' }]),
    turnEvents([{ type: 'text', text: 'Hello again.' }]),
  ]);
  await chat.send('where am I?');
  await chat.send('thanks');
  for (let i = 1; i < requests.length; i++) {
    const prev = requests[i - 1];
    assert.deepEqual(requests[i].slice(0, prev.length), prev, `request ${i} extends request ${i - 1}`);
  }
  // Thinking blocks go back with their signatures.
  assert.equal(requests[1][1].content[0].signature, 'sig');
});

test('a refusal keeps nothing in the chat and runs no tools', async () => {
  const { chat, session, events } = run([
    turnEvents([{ type: 'tool_use', id: 'tu1', name: 'edit', input: middle }], { stopReason: 'refusal', stopDetails: { type: 'refusal', category: 'cyber' } }),
  ]);
  const before = session.font;
  assert.equal(await chat.send('do it'), false);
  assert.equal(session.font, before);
  assert.deepEqual(chat.messages, []);
  assert.equal(events.at(-1).type, 'refusal');
  assert.equal(events.at(-1).category, 'cyber');
});

test('a tool call cut off by max_tokens is not run', async () => {
  const { chat, session, events } = run([
    turnEvents([{ type: 'tool_use', id: 'tu1', name: 'edit', input: middle }], { stopReason: 'max_tokens' }),
  ]);
  const before = session.font;
  assert.equal(await chat.send('do it'), false);
  assert.equal(session.font, before);
  assert.match(events.at(-1).message, /cut off in the middle of a tool call/);
});

test('malformed tool input is dropped and the model is asked again, up to a limit', async () => {
  const bad = () => turnEvents([{ type: 'tool_use', id: 'tu1', name: 'edit', raw: '{"steps": [' }], { stopReason: 'tool_use' });
  const ok = run([bad(), turnEvents([{ type: 'text', text: 'Sorry.' }])]);
  assert.equal(await ok.chat.send('do it'), true);
  assert.equal(ok.requests[1].length, 1, 'the malformed round is not in the history');
  const stuck = run([bad(), bad(), bad(), bad()]);
  assert.equal(await stuck.chat.send('do it'), false);
  assert.match(stuck.events.at(-1).message, /malformed tool calls/);
});

test('a tool error goes back to the model as is_error, which can fix its call', async () => {
  const { chat, session, requests } = run([
    turnEvents([{ type: 'tool_use', id: 'tu1', name: 'edit', input: { ...middle, steps: [{ op: 'insertNode', args: { segment: 's7', at: { t: 1.2 } } }] } }], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'tool_use', id: 'tu2', name: 'edit', input: middle }], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'Fixed.' }]),
  ]);
  assert.equal(await chat.send('add a point'), true);
  const result = requests[1][2].content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /above the maximum 1/);
  assert.equal(nodes(session, 'm-light'), 13);
});

test('pause_turn continues with the same history', async () => {
  const { chat, requests } = run([
    turnEvents([{ type: 'text', text: 'Working' }], { stopReason: 'pause_turn' }),
    turnEvents([{ type: 'text', text: ' on it.' }]),
  ]);
  assert.equal(await chat.send('go'), true);
  assert.equal(requests[1].at(-1).role, 'assistant');
});

test('a transport error keeps nothing and the next turn starts from the last good history', async () => {
  const { chat, requests, events } = run([
    turnEvents([{ type: 'text', text: 'One.' }]),
    new Error('The gateway answered 502.'),
    turnEvents([{ type: 'text', text: 'Three.' }]),
  ]);
  await chat.send('one');
  assert.equal(await chat.send('two'), false);
  assert.match(events.at(-1).message, /502/);
  await chat.send('three');
  assert.deepEqual(requests[2].map((m) => m.role), ['user', 'assistant', 'user']);
  // The first request opens with the skill catalog; later ones are plain text again.
  assert.match(requests[2][0].content[0].text, /^<skills set="/);
  assert.deepEqual([requests[2][0].content.at(-1).text, requests[2][1].content[0].text, requests[2][2].content], ['one', 'One.', 'three']);
});

test('a stream that ends early or carries an error event fails the turn', async () => {
  const partial = turnEvents([{ type: 'text', text: 'Hal' }]).slice(0, 3);
  const a = run([partial]);
  assert.equal(await a.chat.send('x'), false);
  assert.match(a.events.at(-1).message, /ended before it was complete/);
  const b = run([[...partial, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]]);
  assert.equal(await b.chat.send('x'), false);
  assert.match(b.events.at(-1).message, /overloaded_error: Overloaded/);
});

test('the SSE parser handles any chunking, comments and CRLF', () => {
  const events = turnEvents([{ type: 'text', text: 'Hello there' }, { type: 'tool_use', id: 't', name: 'context', input: {} }], { stopReason: 'tool_use' });
  const text = toSSE(events, ': comment\n\n').replace(/\n/g, '\r\n');
  for (const size of [1, 7, 64, text.length]) {
    const p = new SSEParser();
    const out = [];
    for (let i = 0; i < text.length; i += size) out.push(...p.feed(text.slice(i, i + size)));
    out.push(...p.end());
    assert.deepEqual(out.map((e) => e.data), events);
  }
  const turn = new Turn();
  for (const e of events) turn.feed(e);
  assert.deepEqual(turn.content(), [{ type: 'text', text: 'Hello there' }, { type: 'tool_use', id: 't', name: 'context', input: {} }]);
});

test('after a fallback, blocks before the last fallback block are left out of the history', () => {
  const content = [
    { type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', id: 'a', name: 'context', input: {} },
    { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' } },
    { type: 'text', text: 'Hi' },
  ];
  assert.deepEqual(echo(content).map((b) => b.type), ['fallback', 'text']);
  assert.equal(echo([{ type: 'text', text: 'x' }]).length, 1);
});

test('httpTransport reads the stream and turns gateway errors into messages', async () => {
  const events = turnEvents([{ type: 'text', text: 'ok' }]);
  const okFetch = async () => new Response(toSSE(events), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const got = [];
  for await (const e of httpTransport('/api/messages', okFetch)([{ role: 'user', content: 'hi' }])) got.push(e);
  assert.deepEqual(got, events);
  const errFetch = async () => new Response(JSON.stringify({ error: 'No API key.' }), { status: 503 });
  await assert.rejects(async () => { for await (const _ of httpTransport('/api/messages', errFetch)([])); }, /No API key/);
});
