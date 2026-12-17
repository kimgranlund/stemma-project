// A CFF 1 table, read and written again: the INDEX and DICT structures, the charset and Type 2
// charstrings as operator lists. The autohinter (src/export/autohint.js) reads the table
// src/export/cffWrite.js writes, adds hints to its charstrings and Private DICT, and writes it out.
//
//   readCff(bytes) -> { major, minor, names, topDict, strings, gsubrs, charset, charStrings, privateDict }
//   writeCff(cff)  -> bytes            the same layout as cffWrite.js and opentype.js: header, Name, Top DICT, String,
//                                      Global Subr, charset, CharStrings, Private
//   decodeCharString(bytes) -> [number | { op }]   encodeCharString(tokens) -> bytes
//
// A DICT entry keeps the bytes it was read from, so an entry nobody changes is written back as it
// was; offsets in the Top DICT are always written in the 5-byte form, so the layout is one pass.
// Fonts this writer does not handle are refused: CID-keyed fonts, local Subrs and an Encoding.
//
// Sources: Adobe Technical Note #5176, The Compact Font Format Specification (4 December 2003),
// and #5177, The Type 2 Charstring Format (16 March 2000), both read 15 December 2026.

/** Top DICT operators (two-byte ones as 1200 + b1). */
const TOP = { charset: 15, Encoding: 16, CharStrings: 17, Private: 18, ROS: 1230, FDArray: 1236 };
/** Private DICT operators. */
export const PRIV = { BlueValues: 6, OtherBlues: 7, StdHW: 10, StdVW: 11, Subrs: 19, BlueScale: 1209, BlueShift: 1210, BlueFuzz: 1211, StemSnapH: 1212, StemSnapV: 1213, defaultWidthX: 20, nominalWidthX: 21 };

// ---------------------------------------------------------------- INDEX

/**
 * An INDEX at `at`: its items as views into `b` (subarray, not copies) and the offset past its end.
 * The offsets must start at 1, never go down, and stay inside `b`, so a damaged or hostile INDEX is
 * refused before any item is read (#5176, section 5).
 * @param {Uint8Array} b @param {number} at
 */
export function readIndex(b, at) {
  if (!(at >= 0) || at + 2 > b.length) throw new Error('CFF: an INDEX starts past the end of the table');
  const count = (b[at] << 8) | b[at + 1];
  if (!count) return { items: [], end: at + 2 };
  const offSize = b[at + 2];
  if (!(offSize >= 1 && offSize <= 4)) throw new Error(`CFF: an INDEX has offset size ${offSize}, which is not one of 1 to 4`);
  const data = at + 3 + (count + 1) * offSize - 1;
  if (data + 1 > b.length) throw new Error('CFF: an INDEX\'s offsets run past the end of the table');
  const offs = new Array(count + 1);
  for (let i = 0; i <= count; i++) {
    let v = 0;
    for (let k = 0; k < offSize; k++) v = v * 256 + b[at + 3 + i * offSize + k];
    if (i === 0 ? v !== 1 : v < offs[i - 1]) throw new Error('CFF: an INDEX\'s offsets do not start at 1 and go up');
    offs[i] = v;
  }
  if (data + offs[count] > b.length) throw new Error('CFF: an INDEX\'s data runs past the end of the table');
  const items = new Array(count);
  for (let i = 0; i < count; i++) items[i] = b.subarray(data + offs[i], data + offs[i + 1]);
  return { items, end: data + offs[count] };
}

/** An INDEX of the items, offsets in the smallest size that holds them (#5176, section 5). @param {Uint8Array[]} items */
export function writeIndex(items) {
  if (!items.length) return Uint8Array.of(0, 0);
  const total = items.reduce((s, x) => s + x.length, 0) + 1;
  const offSize = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4;
  const out = new Uint8Array(3 + (items.length + 1) * offSize + total - 1);
  out[0] = items.length >> 8; out[1] = items.length & 255; out[2] = offSize;
  let off = 1, p = 3;
  const put = (v) => { for (let k = offSize - 1; k >= 0; k--) out[p++] = Math.floor(v / 256 ** k) & 255; };
  put(off);
  for (const x of items) { off += x.length; put(off); }
  for (const x of items) { out.set(x, p); p += x.length; }
  return out;
}

// ---------------------------------------------------------------- DICT

function readReal(b, i) {
  const nib = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-', ''];
  let s = '';
  for (;;) {
    // A real ends at a nibble f; one that runs to the end of the DICT would otherwise loop forever.
    if (i >= b.length) throw new Error('CFF: a DICT holds a real number that does not end before the DICT does');
    const v = b[i++];
    const hi = v >> 4, lo = v & 15;
    if (hi === 15) break;
    s += nib[hi];
    if (lo === 15) break;
    s += nib[lo];
  }
  return { value: Number(s), end: i };
}

/** A DICT as entries [{ op, operands, raw }], in file order. */
export function readDict(b) {
  const entries = [];
  let ops = [], start = 0, i = 0;
  while (i < b.length) {
    const v = b[i];
    if (v <= 21) {
      let op = v;
      if (v === 12) { op = 1200 + b[i + 1]; i += 2; } else i += 1;
      entries.push({ op, operands: ops, raw: b.slice(start, i) });
      ops = []; start = i;
    } else if (v === 28) { ops.push(((b[i + 1] << 24) >> 16) | b[i + 2]); i += 3; }
    else if (v === 29) { ops.push((b[i + 1] << 24) | (b[i + 2] << 16) | (b[i + 3] << 8) | b[i + 4]); i += 5; }
    else if (v === 30) { const r = readReal(b, i + 1); ops.push(r.value); i = r.end; }
    else if (v >= 32 && v <= 246) { ops.push(v - 139); i += 1; }
    else if (v >= 247 && v <= 250) { ops.push((v - 247) * 256 + b[i + 1] + 108); i += 2; }
    else if (v >= 251 && v <= 254) { ops.push(-(v - 251) * 256 - b[i + 1] - 108); i += 2; }
    else throw new Error(`CFF: DICT byte ${v} is reserved`);
  }
  return entries;
}

function encodeInt(v, long = false) {
  if (!long && v >= -107 && v <= 107) return [v + 139];
  if (!long && v >= 108 && v <= 1131) { const w = v - 108; return [(w >> 8) + 247, w & 255]; }
  if (!long && v >= -1131 && v <= -108) { const w = -v - 108; return [(w >> 8) + 251, w & 255]; }
  if (!long && v >= -32768 && v <= 32767) return [28, (v >> 8) & 255, v & 255];
  return [29, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
}

function encodeReal(v) {
  let s = String(v).toUpperCase().replace('E+', 'E');
  if (s.startsWith('0.')) s = s.slice(1);
  else if (s.startsWith('-0.')) s = '-' + s.slice(2);
  const map = { '.': 10, E: 11, '-': 14 };
  const nibs = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === 'E' && s[i + 1] === '-') { nibs.push(12); i++; continue; }
    nibs.push(s[i] in map ? map[s[i]] : Number(s[i]));
  }
  nibs.push(15);
  if (nibs.length % 2) nibs.push(15);
  const out = [30];
  for (let i = 0; i < nibs.length; i += 2) out.push((nibs[i] << 4) | nibs[i + 1]);
  return out;
}

const operandBytes = (operands, long = false) => operands.flatMap((v) => (Number.isInteger(v) ? encodeInt(v, long) : encodeReal(v)));

/**
 * One DICT entry's bytes. `long` lists the operands written in the 5-byte integer form (offsets).
 * @param {number} op
 * @param {number[]} operands
 * @param {{ long?: boolean[] }} [options]
 */
export function dictEntry(op, operands, { long = [] } = {}) {
  const out = operands.flatMap((v, i) => operandBytes([v], !!long[i]));
  out.push(...(op >= 1200 ? [12, op - 1200] : [op]));
  return Uint8Array.from(out);
}

/** The parts end to end. @param {Uint8Array[]} parts */
export const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const x of parts) { out.set(x, p); p += x.length; }
  return out;
};

const dictBytes = (entries) => concat(entries.map((e) => e.raw));

// ---------------------------------------------------------------- charset

function charsetLength(b, at, nGlyphs) {
  const format = b[at];
  if (format === 0) {
    if (at + 1 + 2 * (nGlyphs - 1) > b.length) throw new Error('CFF: the charset ends before it covers every glyph');
    return 1 + 2 * (nGlyphs - 1);
  }
  if (format !== 1 && format !== 2) throw new Error(`CFF: charset format ${format} is not one of 0, 1, 2`);
  const size = format === 1 ? 3 : 4;
  let covered = 0, p = at + 1;
  while (covered < nGlyphs - 1) {
    if (p + size > b.length) throw new Error('CFF: the charset ends before it covers every glyph');
    const left = format === 1 ? b[p + 2] : (b[p + 2] << 8) | b[p + 3];
    covered += left + 1;
    p += size;
  }
  return p - at;
}

// ---------------------------------------------------------------- the table

/** @param {Uint8Array} b */
export function readCff(b) {
  const [major, minor, hdrSize] = b;
  if (major !== 1) throw new Error(`CFF: major version ${major}; only CFF 1 is read`);
  const names = readIndex(b, hdrSize);
  const tops = readIndex(b, names.end);
  const strings = readIndex(b, tops.end);
  const gsubrs = readIndex(b, strings.end);
  if (tops.items.length !== 1) throw new Error('CFF: a FontSet with more than one font');
  const topDict = readDict(tops.items[0]);
  const get = (op) => topDict.find((e) => e.op === op)?.operands;
  if (get(TOP.ROS) || get(TOP.FDArray)) throw new Error('CFF: CID-keyed fonts are not handled');
  if (get(TOP.Encoding)) throw new Error('CFF: a font with an Encoding is not handled');
  const csAt = get(TOP.CharStrings)?.[0];
  if (csAt == null) throw new Error('CFF: no CharStrings');
  const charStrings = readIndex(b, csAt).items;
  const charsetAt = get(TOP.charset)?.[0];
  // Charsets 0, 1 and 2 are predefined (ISOAdobe, Expert, ExpertSubset); a higher value is an offset.
  if (charsetAt != null && charsetAt > 0 && charsetAt <= 2) throw new Error('CFF: a predefined charset is not handled');
  const charset = charsetAt ? b.slice(charsetAt, charsetAt + charsetLength(b, charsetAt, charStrings.length)) : null;
  const [privSize, privAt] = get(TOP.Private) ?? [0, 0];
  const privateDict = readDict(b.slice(privAt, privAt + privSize));
  if (privateDict.some((e) => e.op === PRIV.Subrs)) throw new Error('CFF: local Subrs are not handled');
  return { major, minor, offSize: b[3], names: names.items, topDict, strings: strings.items, gsubrs: gsubrs.items, charset, charStrings, privateDict };
}

/** @param {ReturnType<typeof readCff>} cff */
export function writeCff(cff) {
  const header = Uint8Array.of(cff.major, cff.minor, 4, cff.offSize);
  const nameIndex = writeIndex(cff.names), stringIndex = writeIndex(cff.strings), gsubrIndex = writeIndex(cff.gsubrs);
  const csIndex = writeIndex(cff.charStrings);
  const priv = dictBytes(cff.privateDict);
  const offsets = (at) => ({ charset: at.charset, CharStrings: at.cs, Private: [priv.length, at.priv] });
  const top = (at) => cff.topDict.map((e) => {
    if (e.op === TOP.charset && cff.charset) return { ...e, raw: dictEntry(e.op, [at.charset], { long: [true] }) };
    if (e.op === TOP.CharStrings) return { ...e, raw: dictEntry(e.op, [at.CharStrings], { long: [true] }) };
    // The Private DICT's size is known before the layout, so only its offset takes the long form.
    if (e.op === TOP.Private) return { ...e, raw: dictEntry(e.op, at.Private, { long: [false, true] }) };
    return e;
  });
  // The Top DICT's size does not depend on the offsets (5-byte form), so measure it once.
  const zero = { charset: 0, CharStrings: 0, Private: [priv.length, 0] };
  const topLen = writeIndex([dictBytes(top(zero))]).length;
  let at = header.length + nameIndex.length + topLen + stringIndex.length + gsubrIndex.length;
  const charsetAt = at; at += cff.charset?.length ?? 0;
  const csAt = at; at += csIndex.length;
  const privAt = at;
  const topIndex = writeIndex([dictBytes(top(offsets({ charset: charsetAt, cs: csAt, priv: privAt })))]);
  if (topIndex.length !== topLen) throw new Error('CFF: the Top DICT changed size while its offsets were set');
  return concat([header, nameIndex, topIndex, stringIndex, gsubrIndex, cff.charset ?? new Uint8Array(0), csIndex, priv]);
}

// ---------------------------------------------------------------- charstrings

const HINT_OPS = new Set([1, 3, 18, 19, 20, 23]); // hstem vstem hstemhm hintmask cntrmask vstemhm

/**
 * A Type 2 charstring as numbers and { op } tokens (two-byte operators as 1200 + b1). A charstring
 * that already has hints is refused: its hintmask bytes cannot be read without counting stems, and
 * the autohinter never replaces existing hints.
 * @param {Uint8Array} b
 */
export function decodeCharString(b) {
  const out = [];
  for (let i = 0; i < b.length;) {
    const v = b[i];
    if (v === 28) { out.push(((b[i + 1] << 24) >> 16) | b[i + 2]); i += 3; }
    else if (v === 255) { out.push(((b[i + 1] << 24) | (b[i + 2] << 16) | (b[i + 3] << 8) | b[i + 4]) / 65536); i += 5; }
    else if (v >= 32 && v <= 246) { out.push(v - 139); i += 1; }
    else if (v >= 247 && v <= 250) { out.push((v - 247) * 256 + b[i + 1] + 108); i += 2; }
    else if (v >= 251 && v <= 254) { out.push(-(v - 251) * 256 - b[i + 1] - 108); i += 2; }
    else if (v === 12) { out.push({ op: 1200 + b[i + 1] }); i += 2; }
    else {
      if (HINT_OPS.has(v)) throw new Error('CFF: the charstring already has hints; the autohinter never replaces hints, so export without autohint to keep them');
      if (v === 10 || v === 29) throw new Error('CFF: subroutine calls are not handled');
      out.push({ op: v }); i += 1;
    }
  }
  return out;
}

/** @param {(number | { op: number })[]} tokens */
export function encodeCharString(tokens) {
  const out = [];
  for (const t of tokens) {
    if (typeof t === 'number') {
      if (Number.isInteger(t) && t >= -32768 && t <= 32767) out.push(...(t >= -1131 && t <= 1131 ? encodeInt(t) : [28, (t >> 8) & 255, t & 255]));
      else { const f = Math.round(t * 65536); out.push(255, (f >>> 24) & 255, (f >>> 16) & 255, (f >>> 8) & 255, f & 255); }
    } else out.push(...(t.op >= 1200 ? [12, t.op - 1200] : [t.op]));
  }
  return Uint8Array.from(out);
}

/** How many operands a stack-clearing operator takes before the first moveto, without the width. */
const FIRST_ARGS = { 21: 2, 22: 1, 4: 1, 14: 0 }; // rmoveto hmoveto vmoveto endchar

/**
 * A charstring with stem hints before its first moveto: `hstem` and `vstem` as Type 2 operand
 * lists (relative pairs, see autohint.js). The width, when the charstring has one, moves to the
 * front, as Type 2 asks (TN 5177, section 4: the width is the first operand of the first
 * stack-clearing operator).
 * @param {(number | { op: number })[]} tokens
 * @param {number[]} hstem
 * @param {number[]} vstem
 */
export function withHints(tokens, hstem, vstem) {
  if (!hstem.length && !vstem.length) return tokens;
  const first = tokens.findIndex((t) => typeof t !== 'number');
  if (first < 0) throw new Error('CFF: a charstring with no operator');
  const op = /** @type {{ op: number }} */ (tokens[first]).op;
  const want = op === 14 && first === 4 ? 4 : FIRST_ARGS[op];
  if (want == null) throw new Error(`CFF: a charstring starts with operator ${op}`);
  const width = first > want ? [/** @type {number} */ (tokens[0])] : [];
  const rest = tokens.slice(width.length);
  return [...width, ...(hstem.length ? [...hstem, { op: 1 }] : []), ...(vstem.length ? [...vstem, { op: 3 }] : []), ...rest];
}
