// The Messages API event stream, read without an SDK: an incremental parser for
// server-sent events and a Turn that rebuilds each content block from its
// events, so the assistant message can go back into the history unchanged
// (thinking blocks with their signatures included).
//
// Event types and deltas follow https://platform.claude.com/docs/en/build-with-claude/streaming
// (checked 2026-12-11): message_start, content_block_start, content_block_delta
// (text_delta, input_json_delta, thinking_delta, signature_delta), content_block_stop,
// message_delta, message_stop, ping, error. New event types may appear; unknown
// ones are ignored.
// Ported from the stemma-prototype gateway (editor/upstream.py).

/** Incremental parser: feed(text) returns the complete events seen so far as { event, data }. */
export class SSEParser {
  constructor() {
    this.buffer = '';
    this.name = null;
    this.data = [];
  }

  feed(text) {
    this.buffer += text;
    const out = [];
    let nl;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).replace(/\r$/, '');
      this.buffer = this.buffer.slice(nl + 1);
      this.line(line, out);
    }
    return out;
  }

  /** Flush a last event that had no blank line after it. */
  end() {
    const out = [];
    if (this.buffer) { this.line(this.buffer.replace(/\r$/, ''), out); this.buffer = ''; }
    this.line('', out);
    return out;
  }

  line(line, out) {
    if (line === '') {
      if (this.data.length) out.push({ event: this.name, data: JSON.parse(this.data.join('\n')) });
      this.name = null;
      this.data = [];
      return;
    }
    if (line.startsWith(':')) return;
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    let value = i < 0 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.name = value;
    else if (field === 'data') this.data.push(value);
  }
}

export class StreamError extends Error {
  constructor(message, { status = null, retryable = false } = {}) {
    super(message);
    this.name = 'StreamError';
    this.status = status;
    this.retryable = retryable;
  }
}

/** One assistant message, rebuilt from its stream events. */
export class Turn {
  constructor() {
    this.message = {};
    this.blocks = [];
    this.rawInputs = new Map(); // index -> tool input JSON text as streamed
    this.badInputs = new Map(); // index -> tool input text that is not valid JSON
    this.stopReason = null;
    this.stopDetails = null;
    this.usage = {};
  }

  feed(ev) {
    switch (ev.type) {
      case 'message_start':
        this.message = ev.message ?? {};
        Object.assign(this.usage, this.message.usage ?? {});
        break;
      case 'content_block_start': {
        this.blocks[ev.index] = { ...ev.content_block };
        if (ev.content_block.type === 'tool_use') this.rawInputs.set(ev.index, '');
        break;
      }
      case 'content_block_delta': {
        const d = ev.delta ?? {};
        const b = this.blocks[ev.index];
        if (d.type === 'input_json_delta') {
          this.rawInputs.set(ev.index, (this.rawInputs.get(ev.index) ?? '') + (d.partial_json ?? ''));
        } else if (b) {
          // text_delta, thinking_delta, signature_delta and any later kind: append each string field.
          for (const [k, v] of Object.entries(d)) if (k !== 'type' && typeof v === 'string') b[k] = (b[k] ?? '') + v;
        }
        break;
      }
      case 'content_block_stop': {
        if (this.rawInputs.has(ev.index)) {
          const text = this.rawInputs.get(ev.index);
          try { this.blocks[ev.index].input = text.trim() ? JSON.parse(text) : {}; }
          catch { this.badInputs.set(ev.index, text); }
        }
        break;
      }
      case 'message_delta':
        if (ev.delta?.stop_reason !== undefined) this.stopReason = ev.delta.stop_reason;
        if (ev.delta?.stop_details !== undefined) this.stopDetails = ev.delta.stop_details;
        Object.assign(this.usage, ev.usage ?? {});
        break;
      case 'error': {
        const e = ev.error ?? {};
        throw new StreamError(`The API stopped the answer: ${e.type ?? 'error'}: ${e.message ?? ''}`.trim(), { retryable: e.type === 'overloaded_error' });
      }
      default:
        // ping, message_stop and event types added later need nothing.
    }
  }

  content() {
    return this.blocks.filter(Boolean);
  }

  /** The tool_use blocks whose input did not parse as JSON. */
  malformed() {
    return [...this.badInputs.keys()].map((i) => this.blocks[i]);
  }
}

/**
 * The assistant content to keep in the history. After a server-side fallback,
 * thinking, redacted_thinking and tool_use blocks before the last fallback block
 * are left out and the fallback block stays in place (as the prototype gateway does).
 */
export function echo(content) {
  let last = -1;
  content.forEach((b, i) => { if (b.type === 'fallback') last = i; });
  if (last < 0) return content;
  const drop = new Set(['thinking', 'redacted_thinking', 'tool_use']);
  return content.filter((b, i) => i >= last || !drop.has(b.type));
}
