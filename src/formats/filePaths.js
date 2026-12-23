// Path helpers for the in-memory file trees. Paths use '/' and are relative to
// a workspace root (the OPFS project directory, a linked folder or a zip).

export function normalize(path) {
  const out = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!out.length || out[out.length - 1] === '..') out.push('..'); else out.pop(); }
    else out.push(part);
  }
  return out.join('/');
}

export const join = (...parts) => normalize(parts.filter((p) => p != null && p !== '').join('/'));
export const dirname = (path) => { const i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i); };
export const basename = (path) => path.slice(path.lastIndexOf('/') + 1);

/** The path of `to` relative to directory `fromDir`. */
export function relative(fromDir, to) {
  const a = normalize(fromDir).split('/').filter(Boolean), b = normalize(to).split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/** A file or folder name made from a font or style name: letters, digits, - and _. */
export const safeName = (s, fallback = 'Untitled') => String(s ?? '').replace(/[^A-Za-z0-9_-]+/g, '') || fallback;

const enc = new TextEncoder(), dec = new TextDecoder();
export const toBytes = (data) => (typeof data === 'string' ? enc.encode(data) : data);
export const toText = (data) => (data == null ? null : typeof data === 'string' ? data : dec.decode(data));

/** Whether two files hold the same bytes; one that is not there is like no other. @param {Uint8Array | null | undefined} a @param {Uint8Array} b */
export function sameBytes(a, b) {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 32-bit FNV-1a of a file's bytes, as 8 hex digits. Enough to tell changed files apart. */
export function hashBytes(data) {
  const b = toBytes(data);
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0') + b.length.toString(16);
}

/** SHA-256 of text or bytes as 64 hex digits (Web Crypto: browser, worker and Node 22). Names content-addressed objects. */
export async function sha256Hex(data) {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', toBytes(data)));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}
