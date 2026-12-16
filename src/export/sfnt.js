// Big-endian binary writing and the sfnt wrapper (the table directory every
// OpenType font starts with). Pure functions of plain data, so they run in the
// store worker as well as in Node.
//
//   const w = new BinWriter(); w.u16(1); w.fixed(1.0); w.bytes(u8); w.toBytes()
//   writeSfnt({ head, hhea, ... }, 'OTTO' | 'ttf')  -> Uint8Array, checksums and head.checkSumAdjustment set
//   readSfnt(bytes) -> { flavor, tables: Map(tag -> Uint8Array) }
//
// Spec: OpenType 1.9.1, "Organization of an OpenType font" (table directory,
// table checksums, checkSumAdjustment = 0xB1B0AFBA - sum of the whole font),
// https://learn.microsoft.com/en-us/typography/opentype/spec/otff, read 11 December 2026.

export class BinWriter {
  constructor(size = 256) { this.buf = new Uint8Array(size); this.view = new DataView(this.buf.buffer); this.length = 0; }
  ensure(n) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next; this.view = new DataView(next.buffer);
  }
  u8(v) { this.ensure(1); this.view.setUint8(this.length, v); this.length += 1; return this; }
  i8(v) { this.ensure(1); this.view.setInt8(this.length, v); this.length += 1; return this; }
  u16(v) { check16(v, 0, 0xffff); this.ensure(2); this.view.setUint16(this.length, v); this.length += 2; return this; }
  i16(v) { check16(v, -0x8000, 0x7fff); this.ensure(2); this.view.setInt16(this.length, v); this.length += 2; return this; }
  u32(v) { this.ensure(4); this.view.setUint32(this.length, v >>> 0); this.length += 4; return this; }
  i32(v) { this.ensure(4); this.view.setInt32(this.length, v); this.length += 4; return this; }
  /** 16.16 fixed. */
  fixed(v) { return this.i32(Math.round(v * 65536)); }
  /** 2.14 fixed. */
  f2dot14(v) { return this.i16(Math.round(v * 16384)); }
  /** LONGDATETIME: seconds since 1904-01-01 UTC, as two 32-bit halves. */
  longDateTime(ms) {
    const s = Math.floor(ms / 1000) + 2082844800;
    return this.u32(Math.floor(s / 4294967296)).u32(s % 4294967296);
  }
  tag(s) { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i) || 32); return this; }
  bytes(u8) { this.ensure(u8.length); this.buf.set(u8, this.length); this.length += u8.length; return this; }
  pad4() { while (this.length % 4) this.u8(0); return this; }
  /** Overwrite a u16 already written (for offsets known later). */
  setU16(at, v) { check16(v, 0, 0xffff); this.view.setUint16(at, v); }
  setU32(at, v) { this.view.setUint32(at, v >>> 0); }
  toBytes() { return this.buf.slice(0, this.length); }
}

function check16(v, lo, hi) {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new RangeError(`sfnt: ${v} does not fit 16 bits (${lo}..${hi})`);
}

export function checksum(bytes) {
  let sum = 0;
  const n = bytes.length;
  for (let i = 0; i < n; i += 4) {
    sum = (sum + (((bytes[i] << 24) | ((bytes[i + 1] ?? 0) << 16) | ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0)) >>> 0)) >>> 0;
  }
  return sum;
}

/**
 * Assemble tables into one font. `tables` maps tag -> Uint8Array. The head
 * table's checkSumAdjustment (bytes 8-11) is zeroed, then set from the whole font.
 */
export function writeSfnt(tables, flavor) {
  const tags = Object.keys(tables).sort(); // the directory is sorted by tag
  const numTables = tags.length;
  let pow = 1, log = 0;
  while (pow * 2 <= numTables) { pow *= 2; log++; }
  const searchRange = pow * 16;
  const w = new BinWriter(1024);
  w.u32(flavor === 'OTTO' ? 0x4f54544f : 0x00010000).u16(numTables).u16(searchRange).u16(log).u16(numTables * 16 - searchRange);
  const dirAt = w.length;
  for (let i = 0; i < numTables; i++) w.u32(0).u32(0).u32(0).u32(0);
  let headOffset = -1;
  tags.forEach((tag, i) => {
    let data = tables[tag];
    if (tag === 'head') { data = data.slice(); data.set([0, 0, 0, 0], 8); headOffset = w.length; }
    const offset = w.length;
    w.bytes(data).pad4();
    const at = dirAt + i * 16;
    for (let k = 0; k < 4; k++) w.buf[at + k] = tag.charCodeAt(k) || 32;
    w.setU32(at + 4, checksum(data));
    w.setU32(at + 8, offset);
    w.setU32(at + 12, data.length);
  });
  const out = w.toBytes();
  if (headOffset >= 0) {
    const adj = (0xb1b0afba - checksum(out)) >>> 0;
    new DataView(out.buffer).setUint32(headOffset + 8, adj);
  }
  return out;
}

/**
 * The tables of a font, by tag, as views into `bytes` (subarray, not copies): a directory of many
 * records over the same bytes costs a view each, not a copy each. A directory that runs past the
 * file, or a record whose table does, is refused (OpenType 1.9.1, font file, table directory).
 */
export function readSfnt(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = v.getUint32(0);
  const flavor = version === 0x4f54544f ? 'OTTO' : version === 0x00010000 ? 'ttf' : null;
  if (!flavor) throw new Error('readSfnt: not an OpenType font');
  const n = v.getUint16(4);
  if (12 + n * 16 > bytes.length) throw new Error(`The font's table directory lists ${n} tables but the file ends before it does.`);
  const tables = new Map();
  const records = [];
  for (let i = 0; i < n; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const sum = v.getUint32(at + 4), offset = v.getUint32(at + 8), length = v.getUint32(at + 12);
    if (offset + length > bytes.length) throw new Error(`The font's ${tag.trim() || 'unnamed'} table runs past the end of the file.`);
    tables.set(tag, bytes.subarray(offset, offset + length));
    records.push({ tag, checksum: sum, offset, length });
  }
  return { flavor, tables, records };
}
