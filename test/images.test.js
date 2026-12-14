// Images in the chat (docs/design/chat-images.md): the pure helpers, the chat's image blocks and
// script lines, the gateway's checks, the save to attachments/ and the problem report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_LIMITS, fitSize, visualTokens, toBase64, fromBase64, sniffType, makeAttachment, attachmentPath,
  imageBlock, imageInfo, imageLabel, imageLine, countImages, createImageDraft, createImageShelf,
} from '../src/agent/images.js';
import { createChat } from '../src/agent/chat.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { loadConfig, checkMessages } from '../gateway/gateway.mjs';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { createDiagnostics } from '../src/diag/capture.js';
import { buildReport, issueText, issueUrl } from '../src/diag/report.js';
import { reportSchema } from '../src/diag/reportSchema.js';
import { validate } from '../src/core/schema.js';
import { chipLabel, chipTitle } from '../src/ui/chatImages.js';
import { turnEvents } from './support/sse.js';

// A 1×1 PNG (the Claude API vision guide's own example image).
const PNG = fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC');
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const png = (name = 'sketch.png') => makeAttachment({ bytes: PNG, width: 1, height: 1, name });

test('an image is fitted to 1,568 px on its long edge and costs ⌈w/28⌉ × ⌈h/28⌉ tokens', () => {
  assert.deepEqual(fitSize(4000, 3000), { width: 1568, height: 1176, scaled: true });
  assert.deepEqual(fitSize(1000, 3136), { width: 500, height: 1568, scaled: true });
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600, scaled: false });
  assert.throws(() => fitSize(0, 10), /must be positive/);
  // The vision guide's table: 1000×1000 is 1,296 visual tokens, 200×200 is 64.
  assert.equal(visualTokens(1000, 1000), 1296);
  assert.equal(visualTokens(200, 200), 64);
  // The long-edge limit keeps every image under the high-resolution tier's 4,784 tokens.
  assert.ok(visualTokens(IMAGE_LIMITS.longEdge, IMAGE_LIMITS.longEdge) <= 4784);
});

test('base64 round-trips bytes, with no line breaks', () => {
  const bytes = new Uint8Array(100_000).map((_, i) => (i * 7) % 256);
  const b64 = toBase64(bytes);
  assert.doesNotMatch(b64, /\s/);
  assert.deepEqual(fromBase64(b64), bytes);
  assert.equal(toBase64(PNG), 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC');
});

test('the type comes from the bytes, not the name, and an attachment is named by its SHA-256', async () => {
  assert.equal(sniffType(PNG), 'image/png');
  assert.equal(sniffType(JPEG), 'image/jpeg');
  assert.equal(sniffType(new TextEncoder().encode('GIF89a......')), 'image/gif');
  assert.equal(sniffType(new TextEncoder().encode('RIFF....WEBPVP8 ')), 'image/webp');
  assert.equal(sniffType(new TextEncoder().encode('<svg xmlns=')), null);
  const a = await png();
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.equal(a.ref, `sha256:${a.hash}`);
  assert.equal(attachmentPath(a), `attachments/${a.hash}.png`);
  assert.deepEqual(imageBlock(a), { type: 'image', source: { type: 'base64', media_type: 'image/png', data: toBase64(PNG) } });
  assert.deepEqual(imageInfo(a), { ref: a.ref, type: 'image/png', width: 1, height: 1, bytes: PNG.length });
  assert.equal(imageLine(a), `# image ${a.ref} attachments/${a.hash}.png 1x1`);
  assert.ok(Object.isFrozen(a));
  // Same bytes, same name; an SVG or text file is refused, and so is one over the size limit.
  assert.equal((await png('other.png')).hash, a.hash);
  await assert.rejects(makeAttachment({ bytes: new TextEncoder().encode('<svg/>'), width: 1, height: 1, name: 'a.svg' }), /a.svg is not a JPEG, PNG, GIF or WebP/);
  const big = new Uint8Array(IMAGE_LIMITS.maxBytes + 1); big.set(PNG);
  await assert.rejects(makeAttachment({ bytes: big, width: 10, height: 10 }), /the limit is 3.0 MB/);
});

test('the composer draft holds up to four images, drops repeats, and empties on take', async () => {
  const draft = createImageDraft();
  const seen = [];
  draft.subscribe((list) => seen.push(list.length));
  const a = await png();
  assert.equal(draft.add(a), true);
  assert.equal(draft.add(a), false, 'a repeat is ignored');
  for (let i = 0; i < 3; i++) draft.add({ ...a, hash: `h${i}` });
  assert.throws(() => draft.add({ ...a, hash: 'h9' }), /can carry 4 images/);
  draft.remove('h0');
  assert.equal(draft.size, 3);
  assert.equal(draft.take().length, 3);
  assert.equal(draft.size, 0);
  assert.deepEqual(seen, [1, 2, 3, 4, 3, 0]);
});

test('the shelf lists each sent image for the next save until it is written', async () => {
  const shelf = createImageShelf();
  const a = await png();
  shelf.keep(a); shelf.keep(a);
  assert.deepEqual(Object.keys(shelf.pending()), [attachmentPath(a)]);
  assert.equal(shelf.get(a.ref), a);
  shelf.saved(Object.keys(shelf.pending()));
  assert.deepEqual(shelf.pending(), {});
  assert.equal(shelf.all().length, 1);
  // Another project opened: the image stays for reports but is not written into that project.
  shelf.opened();
  assert.deepEqual(shelf.pending(), {});
  assert.equal(shelf.all().length, 1);
  shelf.keep(a);
  assert.deepEqual(Object.keys(shelf.pending()), [attachmentPath(a)], 'sent again, it goes with the new project');
});

// ------------------------------------------------------------------ the chat

function chatWith(turns) {
  const requests = [];
  const transport = async function* (messages) {
    requests.push(structuredClone(messages));
    for (const ev of turns.shift()) yield ev;
  };
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  return { chat: createChat({ session, transport }), requests, session };
}

test('images go ahead of the words as base64 image blocks, and the script names them by hash', async () => {
  const { chat, requests, session } = chatWith([
    turnEvents([{ type: 'tool_use', id: 'tu1', name: 'context', input: {} }], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'A round terminal.' }]),
  ]);
  const a = await png();
  assert.equal(await chat.send('match this terminal', { images: [a] }), true);
  const first = requests[0][0];
  assert.equal(first.role, 'user');
  // After the skill catalog (it opens a chat's first request), the image, then the words.
  const blocks = first.content.filter((b) => !(b.type === 'text' && b.text.startsWith('<skills')));
  assert.deepEqual(blocks.map((b) => b.type), ['image', 'text', 'text']);
  assert.equal(blocks[0].source.data, toBase64(PNG));
  // Its name follows it, so a step can place it to trace over.
  assert.equal(blocks[1].text, imageLabel(a));
  assert.match(blocks[1].text, new RegExp(`sha256:${a.hash}`));
  assert.equal(blocks[2].text, 'match this terminal');
  // The image stays in the history, so the next call still sees it.
  assert.equal(countImages(requests[1]), 1);
  assert.equal(countImages(chat.messages), 1);
  // The script: a comment line for the image, then the tool calls; it replays, and the comment runs nothing.
  const script = chat.script().split('\n');
  // The view lines name the glyph and master the next act reads.
  assert.deepEqual(script, ['# request: match this terminal', imageLine(a), 'glyph n', 'master Light', 'status', '# end of request']);
  for (const line of script) await runCommand(session, line);
  assert.equal(await runCommand(session, imageLine(a)), null);
});

test('an image alone is a message; a chat stops at 20 images and refuses before sending', async () => {
  const { chat, requests } = chatWith([turnEvents([{ type: 'text', text: 'A sketch of a g.' }])]);
  const a = await png();
  assert.equal(await chat.send('', { images: [a] }), true);
  assert.deepEqual(requests[0][0].content.filter((b) => !b.text?.startsWith('<skills')).map((b) => b.type), ['image', 'text']);
  await assert.rejects(chat.send(''), /empty/);
  await assert.rejects(chat.send('x', { images: Array(5).fill(a) }), /can carry 4 images/);
  // Fill the history to 20 images by hand: the 21st is refused and nothing is sent.
  const full = Array.from({ length: 19 }, () => ({ role: 'user', content: [imageBlock(a)] }));
  const { chat: c2, requests: r2 } = chatWith([]);
  c2.messages.push(...full);
  // chat.messages is a getter over the history; push into it as a resumed chat would hold.
  await assert.rejects(c2.send('and this', { images: [a, a] }), /already holds 19 images, and a chat holds 20/);
  assert.equal(r2.length, 0);
  // And by size: images over the chat's 24 MB of base64 are refused before sending.
  const huge = { ...a, bytes: new Uint8Array(IMAGE_LIMITS.maxBytes) };
  const { chat: c3, requests: r3 } = chatWith([]);
  c3.messages.push(...Array.from({ length: 8 }, () => ({ role: 'user', content: [imageBlock(huge)] })));
  await assert.rejects(c3.send('one more', { images: [huge] }), /over the 24 MB a chat can send/);
  assert.equal(r3.length, 0);
});

test('a turn that fails keeps no image line in the script', async () => {
  const { chat } = chatWith([[{ type: 'message_start', message: { model: 'm' } }]]);
  const a = await png();
  assert.equal(await chat.send('like this', { images: [a] }), false);
  assert.equal(chat.script(), '');
  assert.equal(countImages(chat.messages), 0);
});

// ------------------------------------------------------------------ the gateway

test('the gateway takes base64 images of the four types and refuses everything else', async () => {
  const lim = loadConfig().limits;
  const a = await png();
  const msg = (blocks, role = 'user') => [{ role: 'user', content: 'hi' }, ...(role === 'assistant' ? [{ role, content: blocks }, { role: 'user', content: 'ok' }] : [{ role, content: blocks }])];
  assert.equal(checkMessages(msg([imageBlock(a), { type: 'text', text: 'like this' }]), lim), null);
  const bad = (source, extra = {}) => checkMessages(msg([{ type: 'image', source, ...extra }]), lim);
  assert.match(bad({ type: 'url', url: 'https://example.com/a.png' }), /must be sent as base64/);
  assert.match(bad({ type: 'file', file_id: 'file_1' }), /must be sent as base64/);
  assert.match(bad({ type: 'base64', media_type: 'image/svg+xml', data: 'AAAA' }), /must be one of image\/jpeg/);
  assert.match(bad({ type: 'base64', media_type: 'image/png', data: 'AAA\nA' }), /base64 with no line breaks/);
  assert.match(bad({ type: 'base64', media_type: 'image/png', data: '' }), /base64 with no line breaks/);
  assert.match(bad({ type: 'base64', media_type: 'image/png', data: 'A'.repeat(lim.maxImageBase64Chars + 4) }), /the limit is/);
  assert.match(bad(imageBlock(a).source, { cache_control: { type: 'ephemeral' } }), /may only have type and source/);
  assert.match(checkMessages(msg([imageBlock(a)], 'assistant'), lim), /may not hold a image block/);
  // A tool result may carry a checked image (reference compare's diff), counted with the chat's images.
  assert.equal(checkMessages(msg([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'IoU 0.95' }, imageBlock(a)] }]), lim), null);
  assert.match(checkMessages(msg([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }] }]), lim), /must be sent as base64/);
  assert.match(checkMessages(msg([{ type: 'tool_result', tool_use_id: 't', content: Array.from({ length: lim.maxToolImages + 1 }, () => imageBlock(a)) }]), lim), /more than \d+ images from tools/);
  assert.match(checkMessages(msg([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'document', source: { type: 'url', url: 'https://example.com/a.pdf' } }] }]), lim), /tool result holds text and images only/);
  assert.equal(checkMessages(msg([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'ok' }] }]), lim), null);
  assert.match(bad({ ...imageBlock(a).source, url: 'https://example.com/a.png' }), /source may only have type, media_type and data/);
  // Words keep the 2 MB budget they had before images: 32 MB of tool results is refused.
  const longResult = { type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(lim.maxTextBytes) };
  assert.match(checkMessages(msg([longResult]), lim), /characters besides its images/);
  const many = Array.from({ length: lim.maxImages }, () => ({ role: 'user', content: [imageBlock(a)] }));
  assert.equal(checkMessages(many, lim), null);
  assert.match(checkMessages([...many, { role: 'user', content: [imageBlock(a)] }], lim), /more than 20 images/);
  // A chat at the person's 20 images still takes the diff images the page keeps.
  const diffs = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: Array.from({ length: lim.maxToolImages }, () => imageBlock(a)) }] };
  assert.equal(checkMessages([...many, { role: 'assistant', content: [{ type: 'text', text: 'comparing' }] }, diffs], lim), null);
});

test('the gateway limits hold the page\'s own limits: 20 images, each within the base64 cap', () => {
  const lim = loadConfig().limits;
  assert.equal(lim.maxImages, IMAGE_LIMITS.perChat);
  assert.equal(lim.maxToolImages, IMAGE_LIMITS.toolImagesPerRequest, 'the page never sends more tool images than the gateway takes');
  assert.ok(Math.ceil(IMAGE_LIMITS.maxBytes / 3) * 4 <= lim.maxImageBase64Chars, 'the largest image the page makes passes the gateway');
  assert.ok(IMAGE_LIMITS.perChatChars + lim.maxTextBytes <= lim.maxRequestBytes, 'a chat at the page\'s image limit, with its words, fits in one request');
  assert.ok(lim.maxImageBase64Chars <= 10 * 1024 * 1024, 'under the API\'s 10 MB per image');
});

// ------------------------------------------------------------------ saving

test('a save writes each sent image once to attachments/ in the project folder', async () => {
  const rootFS = createMemoryFS();
  const store = createProjectStore(rootFS);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  const files = createFileService({ store, session, attachments: shelf, now: () => 1765465200000, newSessionId: () => 'test0001' });
  const a = await png();
  shelf.keep(a);
  const first = await files.save();
  const path = (await rootFS.list('')).find((p) => p.endsWith(`/${first.saved}/${attachmentPath(a)}`));
  assert.ok(path, 'attachments/<sha256>.png is in the project folder');
  assert.deepEqual(await rootFS.read(path), PNG);
  assert.deepEqual(shelf.pending(), {}, 'written once');
  const again = await files.save();
  assert.equal(again.filesChanged, 0);
});

// ------------------------------------------------------------------ the problem report

test('a report lists the chat\'s images by hash, and carries their bytes in the JSON only', async () => {
  const a = await png();
  const d = createDiagnostics({ now: () => 1765465200000 });
  d.chat.user('match this terminal', [imageInfo(a)]);
  const base = { turns: d.chat.turns, now: 1765465200000 };
  const plain = buildReport(base);
  assert.deepEqual(plain.chat.turns[0].images, [imageInfo(a)]);
  assert.equal(plain.images, undefined, 'no bytes unless asked');
  assert.deepEqual(validate(reportSchema, plain, 'report'), []);
  const withShot = buildReport({ ...base, images: [{ ref: a.ref, type: a.mediaType, width: 1, height: 1, source: 'report', data: toBase64(a.bytes) }] });
  assert.deepEqual(validate(reportSchema, withShot, 'report'), []);
  assert.equal(withShot.images[0].data, toBase64(PNG));
  // The issue says the images are in the JSON; neither the text nor the link holds their bytes.
  assert.match(issueText(withShot), /1 image in the report JSON \(1×1\)/);
  assert.ok(!issueText(withShot).includes(toBase64(PNG)));
  assert.ok(!decodeURIComponent(issueUrl(withShot)).includes(toBase64(PNG)));
  // Negative control: a report image without data fails the schema.
  const broken = structuredClone(withShot); delete broken.images[0].data;
  assert.notDeepEqual(validate(reportSchema, broken, 'report'), []);
});

test('the chip says what is sent and what it costs', async () => {
  const a = await makeAttachment({ bytes: PNG, width: 1200, height: 800, name: 'g-sketch.png', from: { width: 4000, height: 2667, bytes: 5_000_000 } });
  assert.equal(chipLabel(a), 'g-sketch.png · 1200×800');
  assert.equal(chipLabel({ ...a, name: '' }), 'Pasted image · 1200×800');
  assert.match(chipTitle(a), /^Sent with your next message as PNG, 1 KB, shrunk from 4000×2667; about 1,247 tokens$/);
});
