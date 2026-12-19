// A CFF 1 table, read and written again: the INDEX and DICT structures, the charset and Type 2
// charstrings as operator lists. The autohinter (src/export/autohint.js) reads the table
// src/export/cffWrite.js writes, adds hints to its charstrings and Private DICT, and writes it out.
//
//   readCff(bytes) -> { major, minor, names, topDict, strings, gsubrs, charset, charStrings, privateDict, cid }
//                                      cid: null, or a CIDFont's { fds: [{ dict }], fdSelect } (one Font DICT, whose
//                                      Private is privateDict)
//   writeCff(cff)  -> bytes            the same layout as cffWrite.js and opentype.js: header, Name, Top DICT, String,
//                                      Global Subr, charset, CharStrings, Private; a CIDFont puts FDSelect after the
//                                      charset and its FDArray before the Private
//   decodeCharString(bytes) -> [number | { op }]   encodeCharString(tokens) -> bytes
//   readCidLayout(bytes, topDict, numGlyphs) -> { ros, fds, fdOf, fdSelect }   a CIDFont's Font DICTs and FDSelect,
//                                      within CID_LIMITS (src/export/readFont.js opens CID-keyed fonts with it)
//
// A DICT entry keeps the bytes it was read from, so an entry nobody changes is written back as it
// was; offsets in the Top DICT are always written in the 5-byte form, so the layout is one pass.
// Fonts this writer does not handle are refused: a CIDFont with more than one Font DICT or a Top DICT Private,
// local Subrs and an Encoding.
//
// Sources: Adobe Technical Note #5176, The Compact Font Format Specification (4 December 2003),
// and #5177, The Type 2 Charstring Format (16 March 2000), both read 15 December 2026.

/** Top DICT operators (two-byte ones as 1200 + b1). */
const TOP = { charset: 15, Encoding: 16, CharStrings: 17, Private: 18, ROS: 1230, FDArray: 1236, FDSelect: 1237 };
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

/**
 * Bounds on one DICT, so a font whose Top DICT claims a whole table as its Private is refused before it fills memory
 * (issue #528): a DICT costs about 320 bytes of memory a byte when every byte is an operator. 64 KB is the bound a
 * CIDFont's DICTs have (CID_LIMITS); Source Han Sans's 18 Privates total 604 bytes at most. An operator takes at most
 * 48 operands (TN 5176, section 4, as #528 cites it).
 */
const DICT_LIMITS = { bytes: 65_536, operands: 48 };

/** A DICT as entries [{ op, operands, raw }], in file order, within DICT_LIMITS. */
export function readDict(b) {
  if (b.length > DICT_LIMITS.bytes) throw new Error(`CFF: a DICT takes ${b.length} bytes, more than the ${DICT_LIMITS.bytes} Stemma reads`);
  const entries = [];
  let ops = [], start = 0, i = 0;
  while (i < b.length) {
    const v = b[i];
    if (v > 21 && ops.length === DICT_LIMITS.operands) throw new Error(`CFF: a DICT operator has more than the ${DICT_LIMITS.operands} operands it may take`);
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

// ---------------------------------------------------------------- CIDFonts

/**
 * Bounds on reading a CIDFont's Font DICTs, so a damaged or hostile table costs time and memory that grow with its
 * size, not with the counts it claims (issue #495; Fable's plan review, 18 December 2026). FDSelect holds a Font
 * DICT's index in a byte, so at most 256. The Font DICTs' bytes and the distinct Private DICTs' bytes may each total
 * 64 KB: a DICT costs about 320 bytes of memory a byte when every byte is an operator, and Source Han Sans's 18
 * Privates total 430 to 604 bytes. The local subroutines of all distinct Subrs INDEXes may total 4 × 65,535 items:
 * Source Han Sans holds 44,027 to 47,029 in all (largest Font DICT 28,764), and 256 Font DICTs sharing or overlapping
 * full INDEXes would otherwise make 16.8 million views from a small table.
 */
export const CID_LIMITS = { fontDicts: 256, fontDictBytes: 65_536, privateBytes: 65_536, localSubrs: 4 * 65_535 };

/** A DICT operand used as an offset or a size: a whole number, not negative. @param {unknown} v @param {string} what */
function byteCount(v, what) {
  if (!(typeof v === 'number' && Number.isInteger(v) && v >= 0)) throw new Error(`CFF: ${what} is ${v}, not a whole number of bytes`);
  return v;
}

/** An INDEX's item count, read before the INDEX is. @param {Uint8Array} b @param {number} at */
function indexCount(b, at) {
  if (!(at >= 0) || at + 2 > b.length) throw new Error('CFF: an INDEX starts past the end of the table');
  return (b[at] << 8) | b[at + 1];
}

/**
 * Which Font DICT each glyph uses: FDSelect format 0 (one byte a glyph) or 3 (ranges), read whole and checked: the
 * first range starts at glyph 0, ranges go strictly up, the sentinel is the glyph count, and every index is below the
 * Font DICT count (TN 5176, section 19). Returns the indices and the table's end.
 * @param {Uint8Array} b @param {number} at @param {number} numGlyphs @param {number} fdCount
 */
function readFdSelect(b, at, numGlyphs, fdCount) {
  const short = () => new Error('CFF: the FDSelect ends before it covers every glyph');
  if (at + 1 > b.length) throw short();
  const format = b[at];
  const fdOf = new Uint8Array(numGlyphs);
  const fd = (v) => { if (v >= fdCount) throw new Error(`CFF: the FDSelect names Font DICT ${v}, but the FDArray holds ${fdCount}`); return v; };
  if (format === 0) {
    if (at + 1 + numGlyphs > b.length) throw short();
    for (let g = 0; g < numGlyphs; g++) fdOf[g] = fd(b[at + 1 + g]);
    return { fdOf, end: at + 1 + numGlyphs };
  }
  if (format !== 3) throw new Error(`CFF: FDSelect format ${format} is not one of 0 and 3`);
  if (at + 3 > b.length) throw short();
  const n = (b[at + 1] << 8) | b[at + 2];
  if (!n) throw new Error('CFF: the FDSelect has no ranges');
  const end = at + 3 + 3 * n + 2;
  if (end > b.length) throw short();
  const sentinel = (b[end - 2] << 8) | b[end - 1];
  if (sentinel !== numGlyphs) throw new Error(`CFF: the FDSelect ends at glyph ${sentinel}, but the font has ${numGlyphs}`);
  for (let r = 0; r < n; r++) {
    const p = at + 3 + 3 * r;
    const first = (b[p] << 8) | b[p + 1], next = r + 1 < n ? (b[p + 3] << 8) | b[p + 4] : sentinel;
    if (r === 0 && first !== 0) throw new Error('CFF: the FDSelect\'s first range does not start at glyph 0');
    if (next <= first) throw new Error('CFF: the FDSelect\'s ranges do not go strictly up');
    fdOf.fill(fd(b[p + 2]), first, next);
  }
  return { fdOf, end };
}

/**
 * A CIDFont's Font DICTs and FDSelect (TN 5176, sections 18 and 19): each Font DICT with its entries, its Private
 * DICT and its local Subrs, read once per distinct Private and per distinct Subrs INDEX and within CID_LIMITS; and
 * the Font DICT of each glyph. ROS without an FDArray (or the reverse), no FDSelect, and an FDArray empty or past 256
 * are refused with the reason, and so is a predefined or absent charset (TN 5176, section 13: "CID fonts must not use
 * predefined charsets"). src/export/readFont.js opens such fonts with it.
 * @param {Uint8Array} b the CFF table @param {{ op: number, operands: number[] }[]} top its Top DICT
 * @param {number} numGlyphs
 */
export function readCidLayout(b, top, numGlyphs) {
  const get = (op) => top.find((e) => e.op === op)?.operands;
  const ros = get(TOP.ROS), fdArray = get(TOP.FDArray), fdSelect = get(TOP.FDSelect);
  if (!ros !== !fdArray) throw new Error(ros ? 'CFF: a CIDFont (ROS) with no FDArray' : 'CFF: an FDArray in a font with no ROS');
  if (!fdSelect) throw new Error('CFF: a CIDFont with no FDSelect');
  const fdArrayAt = byteCount(fdArray[0], 'the FDArray offset'), fdSelectAt = byteCount(fdSelect[0], 'the FDSelect offset');
  const count = indexCount(b, fdArrayAt);
  if (!count || count > CID_LIMITS.fontDicts) throw new Error(`CFF: the FDArray holds ${count} Font DICTs; a CIDFont has 1 to ${CID_LIMITS.fontDicts}`);
  const fdIndex = readIndex(b, fdArrayAt);
  if (fdIndex.end - fdArrayAt > CID_LIMITS.fontDictBytes) throw new Error(`CFF: the Font DICTs take ${fdIndex.end - fdArrayAt} bytes, more than the ${CID_LIMITS.fontDictBytes} Stemma reads`);
  /** @type {Map<string, { op: number, operands: number[], raw: Uint8Array }[]>} */
  const privates = new Map();
  /** @type {Map<number, Uint8Array[]>} */
  const subrsAt = new Map();
  let privateBytes = 0, localSubrs = 0;
  const fds = fdIndex.items.map((item) => {
    const dict = readDict(item);
    // Both operands by index, so a Private with one or none is refused rather than read as undefined (which would
    // also make the running total NaN and switch its bound off).
    const p = dict.find((e) => e.op === TOP.Private)?.operands ?? [0, 0];
    const privSize = byteCount(p[0], 'a Private DICT\'s size'), privAt = byteCount(p[1], 'a Private DICT\'s offset');
    if (privAt + privSize > b.length) throw new Error('CFF: a Private DICT runs past the end of the table');
    const key = `${privAt}:${privSize}`;
    if (!privates.has(key)) {
      privateBytes += privSize;
      if (!(privateBytes <= CID_LIMITS.privateBytes)) throw new Error(`CFF: the Private DICTs take more than the ${CID_LIMITS.privateBytes} bytes Stemma reads`);
      privates.set(key, readDict(b.subarray(privAt, privAt + privSize)));
    }
    const privateDict = /** @type {{ op: number, operands: number[], raw: Uint8Array }[]} */ (privates.get(key));
    const subrsOff = privateDict.find((e) => e.op === PRIV.Subrs)?.operands[0];
    let subrs = /** @type {Uint8Array[]} */ ([]);
    if (subrsOff != null) {
      const at = privAt + byteCount(subrsOff, 'a Subrs offset');
      if (!subrsAt.has(at)) {
        // Counted before the INDEX is built, so the bound holds as it is read, not after.
        localSubrs += indexCount(b, at);
        if (!(localSubrs <= CID_LIMITS.localSubrs)) throw new Error(`CFF: the Font DICTs hold more than ${CID_LIMITS.localSubrs} local subroutines, the most Stemma reads`);
        subrsAt.set(at, readIndex(b, at).items);
      }
      subrs = /** @type {Uint8Array[]} */ (subrsAt.get(at));
    }
    return { dict, privateDict, privAt, privSize, subrs };
  });
  const charsetAt = get(TOP.charset)?.[0];
  if (!(typeof charsetAt === 'number' && charsetAt > 2)) throw new Error('CFF: a CIDFont with no charset of its own (CID fonts must not use a predefined one), so its glyphs cannot be told apart');
  const { fdOf, end } = readFdSelect(b, fdSelectAt, numGlyphs, count);
  return { ros, fds, fdOf, fdSelect: b.slice(fdSelectAt, end) };
}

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
  if (get(TOP.Encoding)) throw new Error('CFF: a font with an Encoding is not handled');
  const csAt = get(TOP.CharStrings)?.[0];
  if (csAt == null) throw new Error('CFF: no CharStrings');
  const charStrings = readIndex(b, csAt).items;
  const charsetAt = get(TOP.charset)?.[0];
  // Charsets 0, 1 and 2 are predefined (ISOAdobe, Expert, ExpertSubset); a higher value is an offset.
  if (charsetAt != null && charsetAt > 0 && charsetAt <= 2) throw new Error('CFF: a predefined charset is not handled');
  const charset = charsetAt ? b.slice(charsetAt, charsetAt + charsetLength(b, charsetAt, charStrings.length)) : null;
  // A CIDFont as Stemma writes it (src/export/cffWrite.js): one Font DICT, whose Private is the font's (issue #494).
  // The Private has one home, privateDict, which the autohinter replaces and writeCff writes.
  let cid = null, privateDict;
  if (get(TOP.ROS) || get(TOP.FDArray)) {
    const layout = readCidLayout(b, topDict, charStrings.length);
    const only = 'readCff reads only the CIDFont Stemma writes; export without --autohint';
    if (layout.fds.length !== 1) throw new Error(`CFF: a CIDFont with ${layout.fds.length} Font DICTs, where Stemma writes one (${only})`);
    if (!layout.fds[0].dict.some((e) => e.op === TOP.Private)) throw new Error(`CFF: a CIDFont whose Font DICT has no Private DICT, so hints would have nowhere to go (${only})`);
    if (get(TOP.Private)) throw new Error(`CFF: a CIDFont with a Private DICT in its Top DICT, where only Font DICTs hold one (${only})`);
    privateDict = layout.fds[0].privateDict;
    cid = { fds: [{ dict: layout.fds[0].dict }], fdSelect: layout.fdSelect };
  } else {
    const [privSize, privAt] = get(TOP.Private) ?? [0, 0];
    privateDict = readDict(b.slice(privAt, privAt + privSize));
  }
  if (privateDict.some((e) => e.op === PRIV.Subrs)) throw new Error('CFF: local Subrs are not handled (the autohinter reads only Stemma\'s own tables, which have none; export without --autohint)');
  return { major, minor, offSize: b[3], names: names.items, topDict, strings: strings.items, gsubrs: gsubrs.items, charset, charStrings, privateDict, cid };
}

/** @param {ReturnType<typeof readCff>} cff */
export function writeCff(cff) {
  if (cff.cid) return writeCidCff(cff);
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

/**
 * A CIDFont in src/export/cffWrite.js's order: header, Name, Top DICT, String, Global Subr, charset, FDSelect,
 * CharStrings, the FDArray (its one Font DICT, whose Private entry points at the Private), Private. Every offset takes
 * the 5-byte form, so the Top DICT and the Font DICT keep their size and the layout is one pass.
 * @param {ReturnType<typeof readCff>} cff
 */
function writeCidCff(cff) {
  const cid = /** @type {NonNullable<typeof cff.cid>} */ (cff.cid);
  const header = Uint8Array.of(cff.major, cff.minor, 4, cff.offSize);
  const nameIndex = writeIndex(cff.names), stringIndex = writeIndex(cff.strings), gsubrIndex = writeIndex(cff.gsubrs);
  const csIndex = writeIndex(cff.charStrings);
  const priv = dictBytes(cff.privateDict);
  const charset = cff.charset ?? new Uint8Array(0);
  const top = (at) => dictBytes(cff.topDict.map((e) => {
    const place = { [TOP.charset]: at.charset, [TOP.CharStrings]: at.cs, [TOP.FDArray]: at.fdArray, [TOP.FDSelect]: at.fdSelect }[e.op];
    return place == null ? e : { ...e, raw: dictEntry(e.op, [place], { long: [true] }) };
  }));
  const fdArray = (privAt) => writeIndex(cid.fds.map((fd) => dictBytes(fd.dict.map((e) => (e.op === TOP.Private ? { ...e, raw: dictEntry(e.op, [priv.length, privAt], { long: [false, true] }) } : e)))));
  const zero = { charset: 0, cs: 0, fdArray: 0, fdSelect: 0 };
  const topLen = writeIndex([top(zero)]).length;
  let at = header.length + nameIndex.length + topLen + stringIndex.length + gsubrIndex.length;
  const charsetAt = at; at += charset.length;
  const fdSelectAt = at; at += cid.fdSelect.length;
  const csAt = at; at += csIndex.length;
  const fdArrayAt = at; at += fdArray(0).length;
  const fdIndex = fdArray(at);
  const topIndex = writeIndex([top({ charset: charsetAt, cs: csAt, fdArray: fdArrayAt, fdSelect: fdSelectAt })]);
  if (topIndex.length !== topLen) throw new Error('CFF: the Top DICT changed size while its offsets were set');
  return concat([header, nameIndex, topIndex, stringIndex, gsubrIndex, charset, cid.fdSelect, csIndex, fdIndex, priv]);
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
