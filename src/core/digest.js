// Digests of bytes and text: the SHA-256 of some bytes, as 'sha256:<64 hex>', through Web Crypto, so it runs
// in the page, a worker and Node 22 (names a built font, issue #86), and a short FNV-1a hash of text.

/**
 * The SHA-256 of some bytes, as 'sha256:<64 hex>'.
 * @param {BufferSource} bytes
 * @returns {Promise<string>}
 */
export async function digestOf(bytes) {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return `sha256:${[...d].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * A short stable hash (FNV-1a, 8 hex digits) of some text, so accepting a proposal can tell the
 * text changed since it was proposed (a skill file). Not for security. Null for no text.
 * @param {unknown} text
 * @returns {string | null}
 */
export function textHash(text) {
  if (text == null) return null;
  let h = 0x811c9dc5;
  const t = String(text);
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
