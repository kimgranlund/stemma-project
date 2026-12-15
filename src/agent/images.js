// Images in the chat: a picture pasted, dropped or picked in the composer goes
// with the next message as a Messages API image block (docs/design/chat-images.md).
// The page shrinks and re-encodes each one before it is sent, names it by the
// SHA-256 of the bytes it sends, and keeps those bytes so a save writes them to
// attachments/<hash>.<ext> in the .stemma project folder.
//
//   const att = await prepareImage(file);          // page only: decode, fit, encode
//   const draft = createImageDraft();              // the composer's pending images
//   draft.add(att); chat.send(text, { images: draft.take() });
//
// Everything but prepareImage is pure and runs in Node tests.
//
// Limits follow the Claude API vision guide (platform.claude.com/docs/en/build-with-claude/vision,
// checked 12 December 2026): JPEG, PNG, GIF and WebP; 10 MB per image base64-encoded; 8000×8000 px;
// more than 20 images in one request gets a stricter per-image size limit; Claude 4.7 and later
// models (every model in gateway/config.json) read up to 2,576 px on the long edge and 4,784
// visual tokens, and an image costs ⌈width / 28⌉ × ⌈height / 28⌉ visual tokens.

import { stripThinkingFrom } from './history.js';

/**
 * An image ready to send: the bytes the page sends, named by their SHA-256.
 * @typedef {{ readonly hash: string, readonly ref: string, readonly mediaType: string, readonly bytes: Uint8Array,
 *   readonly width: number, readonly height: number, readonly name: string, readonly tokens: number,
 *   readonly from?: { width: number, height: number, bytes: number } }} Attachment
 */

/** The media types the API reads. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export const IMAGE_LIMITS = {
  // Long edge after shrinking. 1,568 px is the standard tier's own limit, so no model resizes it
  // again, and it holds an image to at most 3,136 visual tokens (about 1.3 US cents on Opus 5.5).
  longEdge: 1568,
  // Bytes the page sends for one image, before base64. 3 MB is 4 MB encoded, well under the API's 10 MB.
  maxBytes: 3 * 1024 * 1024,
  // What the page will read at all: a bigger file is refused before it is decoded.
  maxInputBytes: 40 * 1024 * 1024,
  // Per message, and per chat: the whole conversation is sent on every call, and above 20 images
  // the API applies a stricter per-image limit, so a chat stops at 20.
  perMessage: 4,
  perChat: 20,
  // Images tools returned (reference compare's diff images, 512 px at most), counted apart from the
  // person's. A request that starts with more than toolImagesPerChat drops the oldest down to two
  // (trimToolImages); within one request they only accumulate, up to toolImagesPerRequest, since a
  // message already sent must not change (src/agent/history.js). 32 images in all stay under the
  // stricter per-image limit above 20 (2,000 px), since the page sends at most 1,568 px.
  toolImagesPerChat: 4,
  toolImagesPerRequest: 12,
  // base64 characters of images per chat: the gateway takes 32 MB a request, and the words need room too.
  perChatChars: 24 * 1024 * 1024,
  // JPEG quality when the page re-encodes. Heavy compression blurs letterforms (the guide warns of it).
  jpegQuality: 0.9,
};

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

/** The size an image is drawn at so its long edge is at most longEdge, keeping its proportions. */
export function fitSize(width, height, longEdge = IMAGE_LIMITS.longEdge) {
  if (!(width > 0 && height > 0)) throw new Error(`fitSize: width and height must be positive, not ${width}×${height}`);
  const k = Math.min(1, longEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), scaled: k < 1 };
}

/** What one image costs the model, in visual tokens (28 × 28 px patches). */
export const visualTokens = (width, height) => Math.ceil(width / 28) * Math.ceil(height / 28);

/** Bytes as base64, with no line breaks (the API refuses them). btoa and atob are in browsers and Node 22. */
export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** base64 text back to bytes. */
export function fromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** SHA-256 of the bytes, as 64 hex digits (Web Crypto: in browsers and in Node 22). src/formats/filePaths.js has the same, out of this folder's reach. */
async function digestHex(bytes) {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The media type the bytes start with, or null: the file's own claim is not trusted. */
export function sniffType(bytes) {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

/**
 * An attachment from bytes the page has already prepared: checks the type and size and names it by hash.
 * @param {{ bytes: Uint8Array, width: number, height: number, name?: string, from?: { width: number, height: number, bytes: number } | null }} img
 * @returns {Promise<Attachment>}
 */
export async function makeAttachment({ bytes, width, height, name = '', from = null }) {
  const mediaType = sniffType(bytes);
  if (!mediaType) throw new Error(`${name || 'The image'} is not a JPEG, PNG, GIF or WebP file.`);
  if (bytes.length > IMAGE_LIMITS.maxBytes) throw new Error(`${name || 'The image'} is ${mb(bytes.length)} after shrinking; the limit is ${mb(IMAGE_LIMITS.maxBytes)}. Try a smaller or simpler image.`);
  const hash = await digestHex(bytes);
  return Object.freeze({ hash, ref: `sha256:${hash}`, mediaType, bytes, width, height, name, tokens: visualTokens(width, height), ...(from ? { from } : {}) });
}

/** Where a save puts the attachment, relative to the project folder. */
export const attachmentPath = (att) => `attachments/${att.hash}.${EXT[att.mediaType]}`;

/** The API's image content block for an attachment. */
export const imageBlock = (att) => ({ type: 'image', source: { type: 'base64', media_type: att.mediaType, data: toBase64(att.bytes) } });

/** The words sent right after an image, so the model can name it in a step (addImage image=sha256:…). */
export const imageLabel = (att) => `The image above is ${att.ref}, ${att.width}×${att.height} px.`;

/** What the transcript, the script and a report say about an image: never its bytes. */
export const imageInfo = (att) => ({ ref: att.ref, type: att.mediaType, width: att.width, height: att.height, bytes: att.bytes.length });

/** The script's line for an image sent with a request: a comment, as an image changes no geometry. */
export const imageLine = (att) => `# image ${att.ref} ${attachmentPath(att)} ${att.width}x${att.height}`;

/** base64 characters of the image blocks in a conversation. */
export function imageChars(messages) {
  let n = 0;
  for (const m of messages ?? []) for (const b of Array.isArray(m?.content) ? m.content : []) if (b?.type === 'image') n += b.source?.data?.length ?? 0;
  return n;
}

/** Image blocks in a conversation, counted the way the API counts them (tool results included). */
export function countImages(messages) {
  let n = 0;
  const walk = (blocks) => {
    if (!Array.isArray(blocks)) return;
    for (const b of blocks) {
      if (b?.type === 'image') n++;
      else if (b?.type === 'tool_result') walk(b.content);
    }
  };
  for (const m of messages ?? []) walk(m?.content);
  return n;
}

/** The words a dropped tool image leaves behind. */
export const DROPPED_TOOL_IMAGE = '(An earlier diff image, dropped to keep the chat small; the numbers above still hold. Compare again to see a new one.)';

/** The words left where a new tool image would go past the request's cap. */
export const TOOL_IMAGE_LEFT_OUT = `(The diff image is left out: this request already holds ${IMAGE_LIMITS.toolImagesPerRequest} images from tools. The numbers above hold; the next message can show new ones.)`;

/** Where each image inside a tool result sits, oldest first: [message, block, part]. @param {any[]} messages */
function toolImagesAt(messages) {
  /** @type {[number, number, number][]} */
  const at = [];
  messages.forEach((m, i) => {
    if (m?.role !== 'user' || !Array.isArray(m.content)) return;
    m.content.forEach((/** @type {any} */ b, j) => {
      if (b?.type === 'tool_result' && Array.isArray(b.content)) b.content.forEach((/** @type {any} */ c, k) => { if (c?.type === 'image') at.push([i, j, k]); });
    });
  });
  return at;
}

/**
 * The conversation with older images a tool returned replaced by a line of text, for the start of a
 * request. Every image is sent again on every call, so a fix-and-compare loop keeps only its latest
 * pictures (docs/design/reference-images.md). Replacing an image changes a message already sent, and
 * every thinking block after it is signed against the old one, so the thinking after the first
 * changed message is removed with it (src/agent/history.js); the caller keeps the result as the
 * history, so later requests extend it unchanged. It drops only when the chat holds more than max
 * images, and then down to keep, so this happens once every few compares, and only between
 * requests, never while a tool call waits for its result. Images the person sent are never dropped.
 * Returns the same array when nothing changes.
 * @param {any[]} messages @param {{ keep?: number, max?: number }} [opts]
 * @returns {any[]}
 */
export function trimToolImages(messages, { keep = 2, max = IMAGE_LIMITS.toolImagesPerChat } = {}) {
  const at = toolImagesAt(messages);
  if (at.length <= max) return messages;
  const drop = at.slice(0, at.length - keep);
  const edited = new Set(drop.map(([i]) => i));
  const out = messages.map((m, i) => (edited.has(i) ? { ...m, content: m.content.map((/** @type {any} */ b) => (b?.type === 'tool_result' && Array.isArray(b.content) ? { ...b, content: [...b.content] } : b)) } : m));
  for (const [i, j, k] of drop) out[i].content[j].content[k] = { type: 'text', text: DROPPED_TOOL_IMAGE };
  return stripThinkingFrom(out, drop[0][0]);
}

/**
 * New tool results with any image that would take the request past max tool images replaced by a
 * line of text, before they are first sent: within a request nothing already sent changes.
 * @param {any[]} results tool_result blocks about to be sent @param {any[]} messages the request so far
 * @param {{ max?: number }} [opts]
 * @returns {any[]}
 */
export function capToolImages(results, messages, { max = IMAGE_LIMITS.toolImagesPerRequest } = {}) {
  let n = toolImagesAt(messages).length;
  return results.map((r) => {
    if (r?.type !== 'tool_result' || !Array.isArray(r.content) || !r.content.some((/** @type {any} */ c) => c?.type === 'image')) return r;
    return { ...r, content: r.content.map((/** @type {any} */ c) => (c?.type !== 'image' ? c : ++n > max ? { type: 'text', text: TOOL_IMAGE_LEFT_OUT } : c)) };
  });
}

/** A tool result's content as text, for the transcript and the chat log: images named, not sent. @param {unknown} content */
export function toolResultText(content) {
  if (!Array.isArray(content)) return content;
  return content.map((/** @type {any} */ c) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : '')).join('\n');
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * Decode an image file, shrink it to IMAGE_LIMITS.longEdge, and encode it as PNG and as JPEG,
 * keeping the smaller: a flat sketch or a screenshot stays PNG, a photo becomes JPEG.
 * Page only (createImageBitmap and a canvas); tests use makeAttachment.
 * @param {Blob & { name?: string }} file
 * @param {{ limits?: typeof IMAGE_LIMITS }} [opts]
 * @returns {Promise<Attachment>}
 */
export async function prepareImage(file, { limits = IMAGE_LIMITS } = {}) {
  const name = file.name || 'The image';
  if (file.size > limits.maxInputBytes) throw new Error(`${name} is ${mb(file.size)}; Stemma reads images up to ${mb(limits.maxInputBytes)}.`);
  // The type comes from the bytes: an SVG, HEIC or BMP is refused even if the browser could draw it.
  if (!sniffType(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) throw new Error(`${name} is not a JPEG, PNG, GIF or WebP image.`);
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch (err) { throw new Error(`${name} could not be read as an image (${err?.message ?? err}).`); }
  try {
    const from = { width: bitmap.width, height: bitmap.height, bytes: file.size };
    const size = fitSize(bitmap.width, bitmap.height, limits.longEdge);
    const canvas = new OffscreenCanvas(size.width, size.height);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    // JPEG has no transparency: draw over white, the colour of the page a sketch was drawn on.
    const flat = new OffscreenCanvas(size.width, size.height);
    const fctx = flat.getContext('2d');
    fctx.fillStyle = '#fff'; // raw colour: a picture for the model, flattened onto paper white, not the chrome
    fctx.fillRect(0, 0, size.width, size.height);
    fctx.drawImage(canvas, 0, 0);
    const jpeg = new Uint8Array(await (await flat.convertToBlob({ type: 'image/jpeg', quality: limits.jpegQuality })).arrayBuffer());
    // Always re-encoded, never the original bytes: a photo's metadata (camera, GPS) stays on the device.
    const bytes = jpeg.length < png.length ? jpeg : png;
    return await makeAttachment({ bytes, width: size.width, height: size.height, name: file.name || '', from });
  } finally {
    bitmap.close?.();
  }
}

/**
 * The composer's images waiting for the next message: add, remove by hash, take on send.
 * Pure: the chip row (src/ui/chatImages.js) subscribes to draw it.
 */
export function createImageDraft({ perMessage = IMAGE_LIMITS.perMessage } = {}) {
  let list = [];
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(list); };
  return {
    /** Add one; a repeat of an image already waiting is ignored. Throws past perMessage. */
    add(att) {
      if (list.some((a) => a.hash === att.hash)) return false;
      if (list.length >= perMessage) throw new Error(`A message can carry ${perMessage} images. Send these first, or remove one.`);
      list = [...list, att];
      notify();
      return true;
    },
    remove(hash) { const before = list.length; list = list.filter((a) => a.hash !== hash); if (list.length !== before) notify(); },
    clear() { if (list.length) { list = []; notify(); } },
    /** The images for the message being sent; the draft is empty after. */
    take() { const out = list; if (out.length) { list = []; notify(); } return out; },
    list: () => list,
    get size() { return list.length; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/**
 * Images the chat has sent, by hash, so a save can write each one once to attachments/, and the
 * images the open project's layers trace over (src/core/backgroundImage.js), so the canvas can draw them.
 * pending(hashes) lists the chat's images sent while this project was open, and those of hashes
 * (the images its layers trace over), that are not yet written; saved(paths) marks them written;
 * opened() starts over for another project: images sent before it stay for reports and for tracing,
 * and are written to it only once one of its layers traces over them. loaded([[path, bytes]]) takes
 * the opened project's own images and returns their hashes: a file whose bytes do not hash to its
 * name is left out. hold(att) makes an image being sent findable while its turn runs, so the
 * agent's tools (reference, addImage) can use it in that turn (issue #276); settle(atts, { kept, used })
 * ends the turn: an image is kept if the chat kept the turn or a layer now traces over it (used: its
 * hashes), and let go otherwise, so a dropped turn leaves nothing behind. get(hash) finds any of
 * the three kinds; all() lists the images the chat kept, not held or on-disk ones.
 */
export function createImageShelf() {
  const byHash = new Map();
  const held = new Map(); // images of the turn being sent, until settle
  const onDisk = new Map(); // the open project's own images, read from its attachments/ folder
  let forProject = new Set(); // hashes sent while this project was open
  let written = new Set();
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };
  const shelf = {
    keep(att) { byHash.set(att.hash, att); held.delete(att.hash); forProject.add(att.hash); notify(); },
    hold(att) { if (!byHash.has(att.hash) && !onDisk.has(att.hash)) held.set(att.hash, att); },
    settle(atts, { kept = false, used = [] } = {}) {
      const inUse = new Set(used);
      for (const att of atts) {
        if (kept || inUse.has(att.hash)) shelf.keep(att);
        else held.delete(att.hash);
      }
    },
    get: (hash) => { const h = String(hash).replace(/^sha256:/, ''); return byHash.get(h) ?? held.get(h) ?? onDisk.get(h) ?? null; },
    all: () => [...byHash.values()],
    pending(hashes = []) {
      const out = {};
      for (const hash of new Set([...forProject, ...hashes])) {
        // A held image counts only through hashes: placed behind a layer while its turn runs.
        const att = byHash.get(hash) ?? held.get(hash);
        if (!att) continue;
        const p = attachmentPath(att);
        if (!written.has(p)) out[p] = att.bytes;
      }
      return out;
    },
    saved(paths) { for (const p of paths) written.add(p); },
    opened() { forProject = new Set(); written = new Set(); onDisk.clear(); notify(); },
    async loaded(files) {
      const took = [];
      for (const [path, bytes] of files) {
        const name = String(path).match(/^attachments\/([0-9a-f]{64})\.[a-z]+$/)?.[1];
        const mediaType = sniffType(bytes);
        if (!name || !mediaType || (await digestHex(bytes)) !== name) continue;
        onDisk.set(name, Object.freeze({ hash: name, ref: `sha256:${name}`, mediaType, bytes, width: null, height: null, name: path, tokens: 0 }));
        written.add(attachmentPath({ hash: name, mediaType }));
        took.push(name);
      }
      if (took.length) notify();
      return took;
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return shelf;
}
