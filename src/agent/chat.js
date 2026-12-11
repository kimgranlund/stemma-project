// The chat agent's loop, in the page. The model call goes through the local
// gateway (gateway/gateway.mjs), which holds the API key and adds the model,
// the system prompt and the tool list; the page holds the conversation and runs
// every tool call in-process against the same session the canvas uses.
//
//   const chat = createChat({ session, onEvent });
//   await chat.send('add a point in the middle of the shoulder');
//
// Page events (onEvent): { type: 'step' | 'delta' | 'tool' | 'usage' | 'refusal' | 'complete' | 'error', ... }.
// 'usage' comes once per model call: { model, stopReason, usage }.
// The history is append-only and changes only when a turn completes: a turn that
// fails, is refused or is stopped keeps nothing, so the next request is the last
// good history plus the new message. Edits the tools already made stay in the
// font and in undo, labelled with their why. The one exception is a turn that
// reaches the model-call limit: it is kept, closed with a note naming the edits it
// made, because those edits are already in the font.
//
// Each tool call is also logged as its CLI line (chat.script()), so a chat
// transcript replays as a script through runCommand.

import { registry } from '../ops/index.js';
import { createModelTools } from './modelTools.js';
import { SSEParser, StreamError, Turn, echo } from './stream.js';

// maxRounds: model calls per request. warnRounds: how many calls before that limit the model is
// told how many it has left, so a long request ends with an answer instead of being cut off.
export const DEFAULT_LIMITS = { maxRounds: 20, warnRounds: 2, maxMessageChars: 20000, maxRepairs: 2 };

// The budget note rides on a tool-result message and stays in the history as sent: editing an
// earlier message would break the thinking blocks bound to it (prefix_mismatch_behavior: error).
// It says "for this request", so a later request doesn't read it as its own budget.
const BUDGET_TAG = '[Stemma budget]';
const budgetNote = (left) => ({
  type: 'text',
  text: left > 1
    ? `${BUDGET_TAG} ${left} model calls are left for this request. Finish now: make the last edit if one is needed, then report what changed and what is left, or ask.`
    : `${BUDGET_TAG} This is the last model call for this request. Answer now without tools: report what changed and what is left, or ask.`,
});

/** Yield the data of each server-sent event in a fetch Response body. */
async function* readEvents(res) {
  const parser = new SSEParser();
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const ev of parser.feed(decoder.decode(value, { stream: true }))) yield ev.data;
  }
  for (const ev of parser.end()) yield ev.data;
}

/**
 * POST the conversation to the gateway and yield the upstream stream's events.
 * pick() gives the chat's { model, effort } for each call (the gateway checks both
 * against its allow-list); an undefined value leaves the gateway's default.
 */
export function httpTransport(url = '/api/messages', fetchImpl = globalThis.fetch, pick = () => ({})) {
  return async function* transport(messages, { signal } = {}) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...pick(), messages }),
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new StreamError(`The gateway is not reachable (${err?.message ?? err}). Start it with npm start.`);
    }
    if (!res.ok) {
      let msg = `The gateway answered ${res.status}.`;
      try { msg = (await res.json()).error ?? msg; } catch { /* keep the status line */ }
      throw new StreamError(msg, { status: res.status });
    }
    yield* readEvents(res);
  };
}

/**
 * The gateway's replay mode, in the page: each model call gets the next
 * recorded upstream stream (urls, in order), whatever the conversation says.
 * Used by the static previews, which have no gateway and never a key. Like the
 * gateway, a call uses up its recording even if it fails or is stopped.
 */
export function replayTransport(urls, fetchImpl = globalThis.fetch) {
  let next = 0;
  const transport = async function* (messages, { signal } = {}) {
    if (next >= urls.length) throw new StreamError('The recording has no more turns. Reload the page to replay it again.', { status: 409 });
    const url = urls[next++];
    let res;
    try { res = await fetchImpl(url, { signal }); } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new StreamError(`The recording ${url} could not be loaded (${err?.message ?? err}).`);
    }
    if (!res.ok) throw new StreamError(`The recording ${url} answered ${res.status}.`, { status: res.status });
    yield* readEvents(res);
  };
  Object.defineProperty(transport, 'turnsLeft', { get: () => urls.length - next });
  return transport;
}

export function createChat({ session, transport = httpTransport(), limits = {}, onEvent = () => {}, tools = createModelTools(registry) } = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const chat = {
    messages: [],
    transcript: [], // { tool, input, cli, isError }
    busy: false,
    controller: null,
  };

  function emit(ev) {
    try { onEvent(ev); } catch (err) { console.error(err); }
  }

  async function callModel(pending) {
    const turn = new Turn();
    const thinking = new Map();
    for await (const ev of transport(pending, { signal: chat.controller.signal })) {
      turn.feed(ev);
      if (ev.type === 'content_block_start' && ev.content_block?.type === 'fallback') {
        const fb = ev.content_block;
        emit({ type: 'step', label: `${fb.from?.model ?? 'The model'} declined; ${fb.to?.model ?? 'a fallback model'} continued` });
      } else if (ev.type === 'content_block_delta') {
        const d = ev.delta ?? {};
        if (d.type === 'text_delta' && d.text) emit({ type: 'delta', text: d.text });
        else if (d.type === 'thinking_delta' && d.thinking) thinking.set(ev.index, (thinking.get(ev.index) ?? '') + d.thinking);
      } else if (ev.type === 'content_block_stop' && thinking.get(ev.index)?.trim()) {
        // With thinking display "updates", these are the model's short progress notes.
        emit({ type: 'step', label: thinking.get(ev.index).trim() });
        thinking.delete(ev.index);
      }
    }
    if (turn.stopReason === null) throw new StreamError('The answer ended before it was complete.');
    // Every model call reports its own usage, so a turn's cost is the sum of its rounds, not the last one.
    emit({ type: 'usage', model: turn.message.model ?? null, stopReason: turn.stopReason, usage: numbers(turn.usage) });
    return turn;
  }

  async function runTools(blocks) {
    const results = [];
    for (const b of blocks) {
      const r = await tools.dispatch(session, b.name, b.input);
      chat.transcript.push({ tool: b.name, input: b.input, cli: r.cli, isError: r.isError });
      emit({ type: 'tool', name: b.name, input: b.input, cli: r.cli, isError: r.isError, result: r.content });
      results.push({ type: 'tool_result', tool_use_id: b.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
    }
    return results;
  }

  /**
   * One user turn: call the model, run its tools, repeat until it answers.
   * context: a note sent ahead of the text in the same user message, such as the canvas
   * selection when the message was sent (session.selectionContext()). It stays in the history.
   */
  async function send(text, { context = null } = {}) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('The message is empty.');
    if (text.length > lim.maxMessageChars) throw new Error(`The message is ${text.length} characters; the limit is ${lim.maxMessageChars}.`);
    if (chat.busy) throw new Error('The agent is still answering. Wait for it, or stop it.');
    chat.busy = true;
    chat.controller = new AbortController();
    // Words the vocabulary doesn't know are queued with the request they came from.
    session.words?.note(text);
    const content = typeof context === 'string' && context.trim() ? [{ type: 'text', text: context }, { type: 'text', text }] : text;
    let pending = [...chat.messages, { role: 'user', content }];
    let rounds = 0, repairs = 0;
    const undoAtStart = session.state?.undoStack?.length ?? 0;
    try {
      for (;;) {
        if (rounds >= lim.maxRounds) {
          // The edits already made stay in the font and in undo; keep the turn too, closed
          // with a note, so the next request knows what happened.
          const labels = (session.state?.undoStack ?? []).slice(undoAtStart).map((e) => e.label);
          const done = labels.length ? `${labels.length} edit${labels.length === 1 ? '' : 's'} applied and kept in undo: ${labels.join('; ')}.` : 'No edits were applied.';
          const note = `Stopped after ${lim.maxRounds} model calls without a final answer. ${done}`;
          chat.messages = [...pending, { role: 'assistant', content: [{ type: 'text', text: `(${note})` }] }];
          emit({ type: 'error', message: note });
          return false;
        }
        if (repairs > lim.maxRepairs) {
          emit({ type: 'error', message: `Stopped after ${repairs} malformed tool calls in a row. Nothing was kept in the chat.` });
          return false;
        }
        rounds++;
        const turn = await callModel(pending);
        const content = echo(turn.content());
        const calls = content.filter((b) => b.type === 'tool_use');

        // Check stop reasons before running any tool: a refusal or a cut-off can
        // leave a tool_use block with partial input.
        if (turn.stopReason === 'refusal') {
          emit({ type: 'refusal', category: turn.stopDetails?.category ?? null, message: 'The model declined this request. Nothing was kept in the chat.' });
          return false;
        }
        if (turn.stopReason === 'max_tokens' && calls.length) {
          emit({ type: 'error', message: 'The answer was cut off in the middle of a tool call. Nothing was kept in the chat.' });
          return false;
        }
        if (turn.stopReason === 'pause_turn') {
          pending = [...pending, { role: 'assistant', content }];
          continue;
        }
        if (calls.length) {
          const bad = new Set(turn.malformed());
          if (calls.some((b) => bad.has(b))) {
            // Input that is not JSON can't be stated in the history: drop this round and ask again.
            repairs++;
            emit({ type: 'step', status: 'failed', label: 'Malformed tool call; asking again' });
            continue;
          }
          const results = await runTools(calls);
          repairs = results.every((r) => r.is_error) ? repairs + 1 : 0;
          const left = lim.maxRounds - rounds;
          const userContent = left > 0 && left <= lim.warnRounds ? [...results, budgetNote(left)] : results;
          pending = [...pending, { role: 'assistant', content }, { role: 'user', content: userContent }];
          continue;
        }
        pending = [...pending, { role: 'assistant', content }];
        chat.messages = pending;
        emit({ type: 'complete', stopReason: turn.stopReason, model: turn.message.model ?? null, usage: numbers(turn.usage) });
        return true;
      }
    } catch (err) {
      if (err?.name === 'AbortError') emit({ type: 'error', message: 'Stopped. Nothing was kept in the chat.' });
      else emit({ type: 'error', message: String(err?.message ?? err) });
      return false;
    } finally {
      session.words?.note(null);
      chat.busy = false;
      chat.controller = null;
    }
  }

  return {
    send,
    stop() { chat.controller?.abort(); },
    reset() { if (!chat.busy) { chat.messages = []; chat.transcript = []; } },
    get messages() { return chat.messages; },
    get transcript() { return chat.transcript; },
    get busy() { return chat.busy; },
    /** The tool calls so far as CLI lines: a replayable script. */
    script() { return chat.transcript.filter((t) => t.cli).map((t) => t.cli).join('\n'); },
  };
}

function numbers(usage) {
  return Object.fromEntries(Object.entries(usage ?? {}).filter(([, v]) => typeof v === 'number'));
}
