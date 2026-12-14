// Keeping the chat's history valid for the thinking blocks in it.
//
// Opus 5.5 (and every model in gateway/config.json) signs each thinking block with a record of
// everything before it: the system prompt, the tools and every earlier message. When the
// conversation comes back, the API checks that record, and the gateway asks for a 400 when it
// fails (thinking.block_binding.prefix_mismatch_behavior "error"). So the chat never changes a
// message it has sent. Where it must (src/agent/images.js trimToolImages), it removes every
// thinking block after the change, on purpose, and keeps the stripped history from then on. And
// if the API still refuses a block, boundBlock() reads which one, and the chat strips from there
// and asks once more (src/agent/chat.js).
//
// Source: platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks and
// .../change-tools-or-instructions (checked 14 December 2026): a change to an earlier message makes
// every thinking block after it invalid; thinking may be left out from the oldest, the newest or all
// blocks, never one in between, and once a block is out it stays out; the 400 names the block as
// "messages.N.content.M: Invalid `signature` in `thinking` block. The block is bound to a different
// conversation."

const THINKING = new Set(['thinking', 'redacted_thinking']);

/**
 * The messages with every thinking and redacted_thinking block at or after message `index`, block
 * `block`, removed. Messages before that point, and messages with nothing to remove, are the same
 * objects. Thinking blocks with nothing between them in one turn are checked together, so a start
 * inside such a run moves back to its first block. An assistant message left with no blocks keeps a
 * line of text, since the API refuses an empty one. Returns the same array when nothing is removed.
 * @param {any[]} messages @param {number} index @param {number} [block]
 * @returns {any[]}
 */
export function stripThinkingFrom(messages, index, block = 0) {
  const at = messages[index]?.content;
  if (Array.isArray(at)) while (block > 0 && THINKING.has(at[block - 1]?.type)) block--;
  let changed = false;
  const out = messages.map((m, i) => {
    if (i < index || m?.role !== 'assistant' || !Array.isArray(m.content)) return m;
    const content = m.content.filter((/** @type {any} */ b, j) => !(THINKING.has(b?.type) && (i > index || j >= block)));
    if (content.length === m.content.length) return m;
    changed = true;
    return { ...m, content: content.length ? content : [{ type: 'text', text: '(No visible answer.)' }] };
  });
  return changed ? out : messages;
}

// The docs say to match only this sentence, since the rest of the message can change.
const BOUND = 'The block is bound to a different conversation';
const PATH = /messages\.(\d+)\.content\.(\d+)/;

/**
 * { index, block } of the thinking block the API refused because the history before it changed,
 * read from the error the gateway passes on; null for any other error. When the error names no
 * block, { index: 0, block: 0 }, so every thinking block goes. The named index can also be lower
 * than the page's (the API joins two messages of the same role in a row, as after pause_turn),
 * which only strips more. A tampered signature gets a 400 without that sentence, and is not
 * something stripping can fix, so it is null too.
 * @param {unknown} err
 * @returns {{ index: number, block: number } | null}
 */
export function boundBlock(err) {
  const text = String(/** @type {any} */ (err)?.message ?? err ?? '');
  if (!text.includes(BOUND)) return null;
  const m = text.match(PATH);
  return m ? { index: Number(m[1]), block: Number(m[2]) } : { index: 0, block: 0 };
}
