// Digests of bytes and text: the SHA-256 of some bytes, as 'sha256:<64 hex>', through Web Crypto, so it runs
// in the page, a worker and Node 22 (names a built font, issue #86), a short FNV-1a hash of text, and
// the digest of a whole model, so a test can tell a replay rebuilt the font a live run left; and
// canonicalJSON, the sorted-key JSON both the digest and the op versions (registry.opVersions) hash.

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

/**
 * JSON with every object's keys sorted, so two values with the same content write the same text
 * however their objects were built. Arrays keep their order. A value JSON cannot hold exactly (a
 * function, undefined in an array, a symbol, a bigint, a number that is not finite, a RegExp, Date, Map or other
 * object that is not plain) is refused, since JSON would drop it or write it as {} without a word.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJSON(value) {
  return JSON.stringify(canon(value));
}

/** @param {any} v @param {string} [at] where v is, for the error @returns {any} */
function canon(v, at = 'value') {
  if (Array.isArray(v)) return v.map((x, i) => canon(x, `${at}[${i}]`));
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const proto = v && typeof v === 'object' ? Object.getPrototypeOf(v) : undefined;
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${at} is ${typeof v === 'object' ? v.constructor?.name ?? 'an object' : typeof v === 'number' ? String(v) : typeof v}, which JSON cannot hold; give plain objects, arrays, strings, finite numbers, booleans and null`);
  }
  // A key whose value is undefined is left out, as JSON leaves it out: it says nothing either way.
  return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, canon(v[k], `${at}.${k}`)]));
}

/**
 * The digest of a model (a font, or any JSON value): the SHA-256 of its JSON with every object's keys
 * sorted, so two fonts with the same content digest the same however their objects were built. A
 * font's glyphs map is written as [name, glyph] pairs in its own order, since that order is the glyph
 * order. Not for security.
 * @param {unknown} model
 * @returns {Promise<string>}
 */
export function modelDigest(model) {
  /** @type {any} */
  const m = model;
  const top = m && typeof m === 'object' && !Array.isArray(m) && m.glyphs && typeof m.glyphs === 'object'
    ? { ...canon({ ...m, glyphs: null }), glyphs: Object.entries(m.glyphs).map(([name, g]) => [name, canon(g)]) }
    : canon(m);
  return digestOf(new TextEncoder().encode(JSON.stringify(top)));
}
