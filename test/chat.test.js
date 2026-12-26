import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat, httpTransport, EMPTY_TURN } from '../src/agent/chat.js';
import { inputHoldsLookup, runCommand } from '../src/agent/cli.js';
import { replayScript } from '../src/agent/scriptFile.js';
import { registry } from '../src/kernel/index.js';
import { checkMessages, loadConfig } from '../gateway/gateway.mjs';
import { SSEParser, StreamError, Turn, echo } from '../src/agent/stream.js';
import { turnEvents, toSSE } from './support/sse.js';
import { boundBlock, stripThinkingFrom } from '../src/agent/history.js';
import { TOOL_IMAGE_LEFT_OUT } from '../src/agent/images.js';
import { callRecord } from '../evals/agent-run.mjs';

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
    { type: 'fallback', from: { model: 'claude-opus-5-6' }, to: { model: 'claude-opus-5' } },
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

// A stand-in for the Messages API's prefix check on thinking blocks (preserved thinking; see
// src/agent/history.js for the source): each thinking block's signature records everything before
// it and the thinking block before it, and a request that sends a block whose history changed gets
// the API's 400. The model asks for a reference compare twice per request, then answers.
function boundApi({ comparesPerRequest = 2 } = {}) {
  const requests = [];
  const prefixOf = (messages, i, j) => JSON.stringify([
    ...messages.slice(0, i).map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : m.content.filter((b) => b.type !== 'thinking') })),
    ...(i < messages.length ? messages[i].content.slice(0, j).filter((b) => b.type !== 'thinking') : []),
  ]);
  const sign = (prefix, prev) => Buffer.from(JSON.stringify({ prefix, prev })).toString('base64');
  let n = 0;
  const transport = async function* (messages) {
    requests.push(structuredClone(messages));
    let prev = null;
    let first = true;
    messages.forEach((m, i) => {
      if (m.role !== 'assistant' || !Array.isArray(m.content)) return;
      m.content.forEach((b, j) => {
        if (b.type !== 'thinking') return;
        const rec = JSON.parse(Buffer.from(b.signature, 'base64').toString());
        if (rec.prefix !== prefixOf(messages, i, j) || (!first && rec.prev !== prev)) {
          throw new StreamError(`The API answered 400: invalid_request_error: messages.${i}.content.${j}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation. Remove the block, or set \`thinking.block_binding.prefix_mismatch_behavior\` to "drop_block".`, { status: 502 });
        }
        prev = b.signature;
        first = false;
      });
    });
    let since = 0;
    for (let i = messages.length - 1; i >= 0 && !(messages[i].role === 'user' && (typeof messages[i].content === 'string' || messages[i].content.some((b) => b.type === 'text'))); i--) if (messages[i].role === 'user') since++;
    const blocks = [{ type: 'thinking', thinking: '' }, since < comparesPerRequest ? { type: 'tool_use', id: `tu${++n}`, name: 'reference', input: { action: 'compare' } } : { type: 'text', text: 'Closer.' }];
    const signature = sign(prefixOf(messages, messages.length, 0), prev);
    for (const ev of turnEvents(blocks, { stopReason: since < comparesPerRequest ? 'tool_use' : 'end_turn' })) {
      yield ev.delta?.type === 'signature_delta' ? { ...ev, delta: { ...ev.delta, signature } } : ev;
    }
  };
  return { transport, requests };
}

/** Model tools whose only tool returns a diff image, as reference compare does. */
const diffTools = {
  async dispatch() {
    return { content: [{ type: 'text', text: '{"iou":0.9}' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }], cli: 'reference compare', isError: false };
  },
};

const toolImageCount = (messages) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result' && Array.isArray(b.content)).flatMap((b) => b.content).filter((c) => c.type === 'image').length;

test('a fix-and-compare loop past four diff images keeps every thinking block valid (issue #303)', async () => {
  const { transport, requests } = boundApi();
  const events = [];
  const chat = createChat({ session: fresh(), transport, tools: diffTools, onEvent: (e) => events.push(e) });
  for (const ask of ['compare the n', 'again', 'again', 'again', 'again']) assert.equal(await chat.send(ask), true, JSON.stringify(events.filter((e) => e.type === 'error')));
  assert.deepEqual(events.filter((e) => e.type === 'error' || e.status === 'failed'), [], 'no 400 and no recovery was needed');
  // Within a request nothing sent changes: each call extends the one before.
  for (let i = 1; i < requests.length; i++) {
    const prev = requests[i - 1], cur = requests[i];
    const sameRequest = cur.length > prev.length && cur[prev.length - 1].role === 'user' && typeof cur.at(-1).content !== 'string' && cur.at(-1).content.every((b) => b.type === 'tool_result');
    if (sameRequest) assert.deepEqual(cur.slice(0, prev.length), prev, `call ${i} extends call ${i - 1}`);
  }
  // Images went only between requests, down to two, and the request after that holds no more than the cap.
  assert.ok(requests.every((r) => toolImageCount(r) <= 12));
  assert.ok(toolImageCount(chat.messages) <= 6);
});

test('a history change the API still refuses is stripped from the refused block and asked once more', async () => {
  const { transport, requests } = boundApi({ comparesPerRequest: 1 });
  const events = [];
  const chat = createChat({ session: fresh(), transport, tools: diffTools, onEvent: (e) => events.push(e) });
  assert.equal(await chat.send('compare the n'), true);
  assert.equal(await chat.send('again'), true);
  // Something rewrites an earlier message, as the old image dropping did.
  chat.messages[0].content = 'compare the n, please';
  assert.equal(await chat.send('once more'), true);
  const step = events.find((e) => e.status === 'failed');
  assert.match(step.label, /history before it changed/);
  const retry = requests.at(-2);
  assert.ok(retry.slice(1).every((m) => m.role !== 'assistant' || m.content.every((b) => b.type !== 'thinking')), 'every thinking block from the refused one on is gone');
  assert.ok(chat.messages.slice(0, 7).every((m) => m.role !== 'assistant' || m.content.every((b) => b.type !== 'thinking')), 'the stripped history is kept');
  assert.equal(await chat.send('and again'), true, 'the next request goes through without a retry');
  assert.equal(events.filter((e) => e.status === 'failed').length, 1);
});

test('a refused signature is retried only once, and a tampered one not at all', async () => {
  const bound = new StreamError('The API answered 400: invalid_request_error: messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.', { status: 502 });
  const tampered = new StreamError('The API answered 400: invalid_request_error: messages.1.content.0: Invalid `signature` in `thinking` block.', { status: 502 });
  const first = run([turnEvents([{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'Hi.' }]), bound, bound]);
  await first.chat.send('hi');
  assert.equal(await first.chat.send('again'), false);
  assert.equal(first.requests.length, 3, 'one retry, then the error');
  assert.equal(first.events.at(-1).code, 'stream');
  const second = run([turnEvents([{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'Hi.' }]), tampered]);
  await second.chat.send('hi');
  assert.equal(await second.chat.send('again'), false);
  assert.equal(second.requests.length, 2, 'no retry for a tampered signature');
});

test('one long request holds at most 12 diff images; the rest are left out before they are sent', async () => {
  const { transport, requests } = boundApi({ comparesPerRequest: 15 });
  const events = [];
  const chat = createChat({ session: fresh(), transport, tools: diffTools, onEvent: (e) => events.push(e) });
  assert.equal(await chat.send('compare until it matches'), true, JSON.stringify(events.filter((e) => e.type === 'error')));
  assert.equal(toolImageCount(requests.at(-1)), 12);
  const results = requests.at(-1).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result');
  assert.equal(results.length, 15);
  assert.equal(results.filter((r) => r.content.some((c) => c.type === 'text' && c.text === TOOL_IMAGE_LEFT_OUT)).length, 3);
  for (let i = 1; i < requests.length; i++) assert.deepEqual(requests[i].slice(0, requests[i - 1].length), requests[i - 1], `call ${i} extends call ${i - 1}`);
});

test('the stripped history is kept even when the retry itself fails', async () => {
  const api = boundApi({ comparesPerRequest: 1 });
  let calls = 0;
  const transport = async function* (messages, opts) {
    // Calls 1 to 4 are the first two requests; call 5 is refused below, and call 6, the retry, fails for another reason.
    if (++calls === 6) throw new StreamError('The API answered 529: overloaded_error: Overloaded', { status: 502 });
    yield* api.transport(messages, opts);
  };
  const events = [];
  const chat = createChat({ session: fresh(), transport, tools: diffTools, onEvent: (e) => events.push(e) });
  assert.equal(await chat.send('compare the n'), true);
  assert.equal(await chat.send('again'), true);
  chat.messages[0].content = 'compare the n, please';
  assert.equal(await chat.send('once more'), false);
  assert.equal(events.filter((e) => e.status === 'failed').length, 1);
  assert.ok(chat.messages.every((m) => m.role !== 'assistant' || m.content.every((b) => b.type !== 'thinking')), 'the stripped history stays after the failed retry');
  assert.equal(await chat.send('once more'), true);
  assert.equal(events.filter((e) => e.status === 'failed').length, 1, 'the next request needs no second recovery');
});

test('boundBlock reads the refused block by its sentence; a turn\'s run of thinking goes together', () => {
  assert.deepEqual(boundBlock(new Error('400: messages.4.content.1: something reworded. The block is bound to a different conversation. Remove it.')), { index: 4, block: 1 });
  assert.deepEqual(boundBlock(new Error('400: The block is bound to a different conversation.')), { index: 0, block: 0 }, 'no path: strip every thinking block');
  assert.equal(boundBlock(new Error('400: messages.4.content.1: Invalid `signature` in `thinking` block.')), null, 'a tampered signature is not retried');
  const t = (s) => ({ type: 'thinking', thinking: '', signature: s });
  const messages = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [t('a'), t('b'), { type: 'text', text: 'x' }, t('c'), { type: 'text', text: 'y' }] }];
  assert.deepEqual(stripThinkingFrom(messages, 1, 1)[1].content.map((b) => b.signature ?? b.text), ['x', 'y'], 'b is in a run with a, so both go, and c after them');
  assert.deepEqual(stripThinkingFrom(messages, 1, 3)[1].content.map((b) => b.signature ?? b.text), ['a', 'b', 'x', 'y']);
  const plain = [{ role: 'user', content: 'hi' }];
  assert.equal(stripThinkingFrom(plain, 0), plain, 'nothing to strip: the same array back');
});

test('a turn that ends with no content after ask keeps a note, so the answer that follows is a valid request', async () => {
  const ask = { question: 'How should we start?', choices: ['I will send a reference image', 'Draw A first'] };
  const { chat, session, requests } = run([
    turnEvents([{ type: 'tool_use', id: 'tu1', name: 'ask', input: ask }], { stopReason: 'tool_use' }),
    // The ask result says to end the turn, and the model may end it with no blocks at all.
    turnEvents([]),
    turnEvents([{ type: 'text', text: 'Send it when ready.' }]),
  ]);
  assert.equal(await chat.send('letter AC/DC in that style'), true);
  assert.deepEqual(chat.messages.at(-1), { role: 'assistant', content: [{ type: 'text', text: EMPTY_TURN }] });
  const { text } = session.tools.answer(undefined, { choice: 1 });
  assert.equal(await chat.send(text), true);
  // Before the fix the third request held an assistant message with content [], which the gateway refused.
  assert.ok(requests[2].every((m) => typeof m.content === 'string' || m.content.length > 0));
  assert.equal(checkMessages(requests[2], loadConfig().limits), null);
});

test('lookup arguments and results stay out of transcripts, tool traces and recorded scripts', async () => {
  const session = fresh();
  const tag = 'PRIVATE_MARKER';
  const tools = { ...session.tools, lookupReference: () => ({ sourceId: tag }) };
  const { chat, events, requests } = run([
    turnEvents([
      { type: 'tool_use', id: 'a', name: 'lookupReference', input: { action: 'search', characters: ['2'], sourceId: tag } },
      { type: 'tool_use', id: 'b', name: 'lookupReference', input: { action: 'search', [tag]: tag } },
    ], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'Checked.' }]),
  ], { ...session, tools });
  await chat.send('Look up the 2.');
  const live = requests[1].at(-1).content;
  assert.equal(JSON.parse(live[0].content).sourceId, tag);
  assert.equal(live[1].is_error, true);
  assert.deepEqual(chat.transcript.map(t => t.cli), ['# lookupReference', '# lookupReference']);
  assert.equal(JSON.stringify([events, chat.transcript, chat.script(), session.state.log]).includes(tag), false);
});

test('discovery before an interrupted lookup cannot leave the private request in a script', async () => {
  const phrase = 'Find 2 with sémaphore';
  const { chat, events } = run([
    turnEvents([{ type: 'tool_use', id: 'doc', name: 'describe', input: { name: 'lookupReference' } }], { stopReason: 'tool_use' }),
    // The stream closes after the lookup input, before the stop reason arrives.
    turnEvents([{ type: 'tool_use', id: 'a', name: 'lookupReference', input: { action: 'interpret', phrase } }]).slice(0, -2),
  ]);
  assert.equal(await chat.send(phrase), false);
  assert.equal(events.at(-1).code, 'stream');
  assert.match(chat.script(), /help lookupReference/);
  assert.doesNotMatch(chat.script(), /sémaphore/);
});

test('a lookup after a line end in a line of the command tool leaves no word in a record, also after an edit that landed', async () => {
  const phrase = 'Find 2 with sémaphore', body = JSON.stringify({ action: 'interpret', phrase });
  const lines = ['\n', '\r', '\r\n', '\u2028', '\u2029'].flatMap((end) => [`check n${end}lookupReference ${body}`, `# a note${end}command lookupReference ${body}`])
    // Where it cannot be told whether the line holds a lookup, the words are left out.
    .concat([`# lookupReference ${body}`, `check n lookupReference ${body}`, 'check n lookupReference Find 2 with sémaphore', `check "n\nlookupReference ${body}`, `edit setWidth width=700 -- see lookupReference ${body}`]);
  const edit = turnEvents([{ type: 'tool_use', id: 'e', name: 'edit', input: { steps: [{ op: 'setWidth', args: { width: 700 } }], why: 'Wider' } }], { stopReason: 'tool_use' });
  for (const line of lines) for (const input of [{ line }, { why: 'x', line }, { line: 'check n', why: line }]) for (const broken of [false, true]) {
    const call = turnEvents([{ type: 'tool_use', id: 'a', name: 'command', input }], { stopReason: 'tool_use' });
    const { chat, session, events } = run([edit, ...(broken ? [call.slice(0, -2)] : [call, turnEvents([{ type: 'text', text: 'No.' }])])]);
    await chat.send(phrase);
    const what = `${JSON.stringify(input)}${broken ? ', broken off' : ''}`;
    assert.match(chat.script(), /setWidth/, 'the edit landed');
    assert.equal(session.state.undoStack.length, 1, 'and nothing after it');
    assert.doesNotMatch(JSON.stringify([events, chat.transcript, chat.script(), session.scriptText(), session.state.log, chat.transcript.map((c) => callRecord({ ...c, name: c.tool }))]), /sémaphore/, what);
  }
});

test('a call of the command tool that names the lookup beside other words leaves none of them in a record, wherever the name stands', async () => {
  const phrase = 'Find 2 with sémaphore';
  const inputs = [
    // Help for the name is let through only as the whole line.
    ...['\n', '\r', '\r\n', '\u2028', '\u2029', ' ', ' -- '].flatMap((gap) => ['help', 'describe'].map((help) => ({ line: `${help} lookupReference${gap}${phrase}` }))),
    { line: `${phrase}\nhelp lookupReference` }, { line: `check "n\nlookupReference ${phrase}"` },
    ...['lookupReference', 'LOOKUPREFERENCE'].flatMap((name) => [{ line: 'check n', [name]: { action: 'interpret', phrase } }, { [name]: phrase, line: 'check n' }, { line: 'check n', args: { [name]: phrase } }]),
    // A quote that closes later hides nothing, and a stray field beside the help line may hold the words.
    { line: `scene proof "lookupReference ${phrase}"` }, { line: `scene proof 'lookupReference ${phrase}'` }, { line: `checkpoint 'a -- lookupReference's ${phrase}` }, { line: `edit setWidth width=710 -- lookupReference ${phrase}` },
    { [`help lookupReference`]: phrase }, { [phrase]: 'help lookupReference' }, { note: 'help lookupReference', line: [phrase] }, { line: ['help lookupReference', phrase] },
    // The Kelvin sign is a k to the command line, which reads its commands in small letters.
    { line: `loo\u212aupReference ${phrase}` }, { line: `find n | LOO\u212aUPREFERENCE ${phrase}` },
    { line: 'help lookupReference', phrase }, { [phrase]: 1, line: 'help lookupReference' },
    { line: 'lookupReference', [phrase]: 1 }, { [phrase]: 1, line: 'check n | lookupReference' },
  ];
  const edit = turnEvents([{ type: 'tool_use', id: 'e', name: 'edit', input: { steps: [{ op: 'setWidth', args: { width: 700 } }], why: 'Wider' } }], { stopReason: 'tool_use' });
  for (const input of [...inputs, { line: 'help lookupReference' }, { line: 'check n' }]) {
    // What a part of the call was read as, the whole is read as too.
    const json = JSON.stringify(input), whole = inputHoldsLookup(json);
    assert.equal(whole, inputs.includes(input), json);
    if (!whole) for (let k = 0; k < json.length; k++) assert.equal(inputHoldsLookup(json.slice(0, k)), false, json.slice(0, k));
  }
  for (const input of inputs) for (const broken of [false, true]) {
    const call = turnEvents([{ type: 'tool_use', id: 'a', name: 'command', input }], { stopReason: 'tool_use' });
    const { chat, session, events } = run([edit, ...(broken ? [call.slice(0, -2)] : [call, turnEvents([{ type: 'text', text: 'No.' }])])]);
    await chat.send(phrase);
    assert.equal(session.state.undoStack.length, 1);
    if (!broken) assert.equal(chat.transcript.at(-1).isError, true, 'refused');
    assert.doesNotMatch(JSON.stringify([events, chat.transcript, chat.script(), session.scriptText(), session.state.log, chat.transcript.map((c) => callRecord({ ...c, name: c.tool }))]), /sémaphore/, `${JSON.stringify(input)}${broken ? ', broken off' : ''}`);
  }
});

test('a lookup in a line of the command tool leaves no word of it in a record, also when the stream breaks off', async () => {
  const phrase = 'Find 2 with sémaphore', body = JSON.stringify({ action: 'interpret', phrase });
  for (const line of [`lookupReference ${body}`, `"lookupReference" ${body}`, `command lookupReference ${body}`, `command 'lookupreference' ${body}`, `command /lookupReference ${body}`, `command stemma command > lookupReference ${body}`, `find n / all >> node | lookupReference ${body}`]) for (const broken of [false, true]) {
    const call = turnEvents([{ type: 'tool_use', id: 'a', name: 'command', input: { line } }], { stopReason: 'tool_use' });
    const { chat, session, events, requests } = run([
      turnEvents([{ type: 'tool_use', id: 'doc', name: 'describe', input: { name: 'lookupReference' } }], { stopReason: 'tool_use' }),
      ...(broken ? [call.slice(0, -2)] : [call, turnEvents([{ type: 'text', text: 'No.' }])]),
    ]);
    assert.equal(await chat.send(phrase), !broken, line);
    assert.doesNotMatch(JSON.stringify([events, chat.transcript, chat.script(), session.state.log]), /sémaphore/, `${line}${broken ? ', broken off' : ''}`);
    if (!broken) assert.equal(requests[2].at(-1).content[0].is_error, true, 'refused in a line');
  }
  // The name can arrive with an escape in it.
  const raw = JSON.stringify({ line: `lookupReference ${body}` }).replace('lookup', '\\u006cookup');
  const spelt = run([turnEvents([{ type: 'tool_use', id: 'doc', name: 'describe', input: { name: 'n' } }], { stopReason: 'tool_use' }), turnEvents([{ type: 'tool_use', id: 'a', name: 'command', raw }]).slice(0, -2)]);
  await spelt.chat.send(phrase);
  assert.match(spelt.chat.script(), /help n|describe n/);
  assert.doesNotMatch(spelt.chat.script(), /sémaphore/);
  // Any other line keeps the request beside it, also one that asks what the lookup does.
  for (const line of ['check n', 'help lookupReference']) {
    const { chat } = run([turnEvents([{ type: 'tool_use', id: 'a', name: 'command', input: { line } }], { stopReason: 'tool_use' }), turnEvents([{ type: 'text', text: 'Fine.' }])]);
    await chat.send('Check the n');
    assert.equal(chat.script(), `# request: Check the n\nglyph n\nmaster Light\n${line}\n# end of request`);
  }
});

test("a private phrase in the designer's own message stays out of the request comment and replay", async (t) => {
  const phrase = 'Find 2 with sémaphore';
  for (const invalid of [false, true]) {
    const input = { action: 'interpret', phrase, ...(invalid && { characters: ['2'] }) };
    const { chat, session, requests, events } = run([
      turnEvents([{ type: 'tool_use', id: 'a', name: 'lookupReference', input }], { stopReason: 'tool_use' }),
      turnEvents([{ type: 'text', text: 'Checked.' }]),
    ]);
    const before = session.font;
    assert.equal(await chat.send(phrase), true);
    // Only the live exchange needs the original text. Even a rejected call records a comment.
    assert.deepEqual(requests[1][1].content[0].input, input);
    const result = requests[1].at(-1).content[0];
    assert.equal(!!result.is_error, invalid);
    if (!invalid) assert.equal(JSON.parse(result.content).request.reason, 'unknown');
    assert.deepEqual(chat.transcript.map(t => t.cli), ['# lookupReference']);
    assert.doesNotMatch(JSON.stringify([result, events, chat.transcript, chat.script(), session.state.log]), /sémaphore/);
    assert.equal(session.font, before);
    assert.equal(session.tools.history().undo.length, 0);
    assert.equal(session.words.size, 0);

    // Force a save. Both script variants must replay the later edit exactly once, with no read.
    await runCommand(session, 'edit setWidth width=621 -- Separate edit');
    const saved = await session.scriptFile();
    for (const text of [saved.text, saved.committed]) {
      assert.doesNotMatch(text, /sémaphore/);
      assert.match(text, /^# lookupReference$/m);
      const copy = fresh();
      const read = t.mock.method(copy.tools, 'lookupReference');
      const run = (line, opts) => runCommand(copy, line, { record: false, ...opts });
      const replay = await replayScript(text, { registry, run });
      assert.deepEqual(replay.failures, []);
      assert.equal(read.mock.callCount(), 0);
      assert.equal(copy.tools.history().undo.length, 1);
      assert.equal(copy.font.glyphs.n.layers['m-light'].width, 621);
      assert.equal(copy.words.size, 0);
    }
  }
});
