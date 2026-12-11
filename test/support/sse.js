// Build Messages API event streams by hand for tests: blocks in, SSE text or event objects out.

/**
 * blocks: { type: 'text', text } | { type: 'thinking', thinking } | { type: 'tool_use', id, name, input }
 * (or raw: 'not json' for a malformed input) | { type: 'fallback', from, to }.
 */
export function turnEvents(blocks, { stopReason = 'end_turn', stopDetails = null, model = 'claude-opus-5-5', id = 'msg_test' } = {}) {
  const ev = [{ type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 10, output_tokens: 1 } } }];
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const part of b.text.match(/.{1,24}/gs) ?? []) ev.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
    } else if (b.type === 'thinking') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } });
      ev.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } });
      ev.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
    } else if (b.type === 'tool_use') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      const json = b.raw ?? JSON.stringify(b.input);
      for (const part of json.match(/.{1,16}/gs) ?? []) ev.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } });
    } else {
      ev.push({ type: 'content_block_start', index, content_block: { ...b } });
    }
    ev.push({ type: 'content_block_stop', index });
  });
  ev.push({ type: 'message_delta', delta: { stop_reason: stopReason, stop_details: stopDetails }, usage: { output_tokens: 42 } });
  ev.push({ type: 'message_stop' });
  return ev;
}

export function toSSE(events, header = '') {
  return header + events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}
