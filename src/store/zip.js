// .stemma.zip: the project tree as one file, for sharing and for saving in
// browsers that cannot write a folder (Firefox, Safari).
//
// zipTree(files) -> Uint8Array and unzipTree(bytes) -> Map<path, Uint8Array>.
// Entries are deflated with CompressionStream('deflate-raw') where it helps,
// stored otherwise. Timestamps are fixed, so the same tree gives the same bytes.

import { toBytes } from '../formats/filePaths.js';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function streamBytes(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const deflate = (b) => streamBytes(b, new CompressionStream('deflate-raw'));
const inflate = (b) => streamBytes(b, new DecompressionStream('deflate-raw'));

const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01 00:00

/** Zip a Map (or iterable of [path, data]) of files. Paths are sorted. */
export async function zipTree(files) {
  const enc = new TextEncoder();
  const entries = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [path, data] of entries) {
    const raw = toBytes(data);
    const name = enc.encode(path);
    const crc = crc32(raw);
    let body = raw, method = 0;
    if (raw.length > 64 && typeof CompressionStream !== 'undefined') {
      const d = await deflate(raw);
      if (d.length < raw.length) { body = d; method = 8; }
    }
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, method, true);
    local.setUint16(10, DOS_TIME, true);
    local.setUint16(12, DOS_DATE, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), name, body);

    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, method, true);
    c.setUint16(12, DOS_TIME, true);
    c.setUint16(14, DOS_DATE, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, body.length, true);
    c.setUint32(24, raw.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const centralSize = central.reduce((s, b) => s + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let p = 0;
  for (const b of all) { out.set(b, p); p += b.length; }
  return out;
}

/** Read a zip into a Map of path -> bytes. Folders are skipped. Supports stored and deflated entries. */
export async function unzipTree(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This is not a zip file.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = new Map();
  for (let k = 0; k < count; k++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('The zip directory is damaged.');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error(`${name} is encrypted.`);
    if (local + 30 > u8.length) throw new Error('The zip directory is damaged.');
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const body = u8.subarray(start, start + csize);
    const data = method === 0 ? body.slice() : method === 8 ? await inflate(body).catch(() => { throw new Error(`${name} is damaged (it cannot be unpacked).`); }) : null;
    if (!data) throw new Error(`${name} uses zip method ${method}, which Stemma cannot read.`);
    if (crc32(data) !== crc) throw new Error(`${name} is damaged (checksum mismatch).`);
    const clean = name.replace(/\\/g, '/');
    if (clean.split('/').includes('..') || clean.startsWith('/')) throw new Error(`${name} points outside the project.`);
    if (clean.startsWith('__MACOSX/') || clean.endsWith('.DS_Store')) continue;
    out.set(clean, data);
  }
  return out;
}
