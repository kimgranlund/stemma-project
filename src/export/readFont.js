// A compiled font read back into editable data: the first slice of opening compiled fonts
// (docs/design/opening-compiled-fonts.md), a static CFF-flavoured OpenType font (.otf).
//
//   readOpenTypeFont(bytes) -> { familyName, styleName, unitsPerEm, metrics, glyphs, report }
//     glyphs: [{ name, unicodes, width, contours }] in glyph id order; a contour is its points in
//     UFO order (on-curve points typed 'line' or 'curve', off-curve points untyped), closed.
//     report: { flavor, tables, names, notRead } — what the store's import report says.
//
// Read: head, hhea, hmtx, maxp, cmap (the Unicode subtables), name, OS/2, post, and the CFF table:
// its charset (glyph names, or CIDs in a CID-keyed font) and its Type 2 charstrings with global and local
// subroutines, a CID-keyed font's through each glyph's Font DICT (readCidLayout in cff.js).
// Not read in this slice, and named in the report: TrueType outlines, GPOS and GDEF (kerning and
// mark anchors), GSUB, hints, and every other table.
//
// Sources, read 15 December 2026: OpenType 1.9.1 (https://learn.microsoft.com/en-us/typography/opentype/spec/,
// the head, hhea, hmtx, maxp, cmap, name, OS/2 and post chapters); Adobe Technical Note #5176, The Compact
// Font Format Specification, and #5177, The Type 2 Charstring Format, as cited in src/export/cff.js.

import { readSfnt } from './sfnt.js';
import { readIndex, readDict, readCidLayout, PRIV } from './cff.js';
import { STANDARD_STRINGS } from './cffStrings.js';
import { drain } from '../core/slices.js';
import { codePointName } from '../core/unicode.js';

/** Top DICT operators this reader needs (two-byte ones as 1200 + b1). */
const TOP = { charset: 15, Encoding: 16, CharStrings: 17, Private: 18, FontMatrix: 1207, ROS: 1230, FDArray: 1236 };
/** Glyph names a plain-object key cannot hold: assigning them sets the prototype instead. */
const RESERVED_NAMES = new Set(['__proto__']);
/** Tables read here; any other table in the font is listed in the report as not read. */
const READ = new Set(['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'name', 'OS/2', 'post', 'CFF ']);

/**
 * The budgets that bound a read, so a damaged or hostile font is refused, or opened shortened, in
 * time and memory that grow with its size and not with the counts it claims. Each is one of:
 * - nameLength: a glyph name past 63 characters is shortened to 63 and the report says so. 63 is the
 *   OpenType limit ("Names must be no longer than 63 characters", OpenType 1.9.1, post table, version
 *   2.0, read 16 December 2026). Each CFF string id is decoded once, and only its first 63 bytes.
 * - points: the outline points the whole font may draw, at most `perByte` for each byte of the file,
 *   never fewer than `min` nor more than `max`; past the budget the font is refused. Stemma's own:
 *   Inter Bold draws 0.14 a byte (87,135 points in 626,056 bytes), so 2 a byte is 14 times that. The
 *   ceiling is set by what opening the result as a project costs, not by the reader: 1.9 million
 *   points read in 0.6 s and 320 MB, then open as a project in 27 s and 2.6 GB (Node 22, 16 December
 *   2026; docs/design/opening-compiled-fonts.md, Decisions).
 * The charstring operations a font may run are budgeted in CHARSTRING_LIMITS; the cmap maps at most
 * the code points Unicode has; the tables are views into the file, never copies.
 */
export const READ_LIMITS = { nameLength: 63, points: { perByte: 2, min: 250_000, max: 2_000_000 } };

/** The points a file of n bytes may draw (READ_LIMITS.points). @param {number} n */
export const pointBudget = (n) => Math.min(READ_LIMITS.points.max, Math.max(READ_LIMITS.points.min, Math.floor(n * READ_LIMITS.points.perByte)));

/** @param {Uint8Array} bytes */
export function readOpenTypeFont(bytes) { return drain(readFontSteps(bytes)); }

/**
 * readOpenTypeFont as a generator (src/core/slices.js): it yields after each glyph and each block of
 * code points, so the page can read a font in slices (src/store/client.js) with the same code a worker
 * runs at once. The result also carries `fingerprint`: { glyphs, points, operations, hash }, numbers
 * the page and the store worker each compute from their own read and compare (fingerprintOf).
 * @param {Uint8Array} bytes
 * @returns {Generator<void, any, unknown>}
 */
export function* readFontSteps(bytes) {
  try {
    return yield* readFont(bytes);
  } catch (err) {
    // A table shorter than its own counts say reads past its end; say so plainly, not as a RangeError.
    // Nothing else here throws a RangeError: subroutines nest at most ten deep and no call spreads an
    // array of unbounded length (latin1), so the stack cannot overflow.
    if (err instanceof RangeError) throw new Error('The file is cut short or damaged: a table ends before the data it describes.');
    throw err;
  }
}

/** @param {Uint8Array} bytes */
function* readFont(bytes) {
  const { flavor, tables } = readSfnt(bytes);
  if (flavor !== 'OTTO') throw new Error('This font has TrueType outlines (.ttf); Stemma opens CFF-flavoured .otf fonts so far.');
  for (const tag of ['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'CFF ']) if (!tables.has(tag)) throw new Error(`This font has no ${tag.trim()} table, so it cannot be opened.`);
  const view = (tag) => { const b = tables.get(tag); return b ? new DataView(b.buffer, b.byteOffset, b.byteLength) : null; };

  const head = view('head'), hhea = view('hhea'), maxp = view('maxp'), os2 = view('OS/2'), post = view('post');
  const unitsPerEm = head.getUint16(18);
  const numGlyphs = maxp.getUint16(4);
  const widths = readWidths(view('hmtx'), hhea.getUint16(34), numGlyphs);
  const { map: unicodes, dropped } = yield* readCmap(tables.get('cmap'), numGlyphs);
  const names = readNames(tables.get('name'));
  const cff = yield* readCffGlyphs(tables.get('CFF '), numGlyphs, pointBudget(bytes.length), unitsPerEm);

  const metrics = {
    ascender: os2 && os2.byteLength >= 72 ? os2.getInt16(68) : hhea.getInt16(4),
    descender: os2 && os2.byteLength >= 72 ? os2.getInt16(70) : hhea.getInt16(6),
    xHeight: os2 && os2.getUint16(0) >= 2 && os2.byteLength >= 90 ? os2.getInt16(86) : null,
    capHeight: os2 && os2.getUint16(0) >= 2 && os2.byteLength >= 90 ? os2.getInt16(88) : null,
    italicAngle: post ? post.getInt32(4) / 65536 : 0,
  };

  // Glyph names: the CFF charset's, as Glyphs keeps the file's own names on request; a font without
  // a charset gets uniXXXX (or uXXXXX past U+FFFF) names from cmap, and glyphN for glyphs no code point
  // maps to; a CID-keyed font, which carries no names, cidNNNNN by its CID.
  const byGlyph = new Map();
  for (const [code, gid] of unicodes) {
    if (!byGlyph.has(gid)) byGlyph.set(gid, []);
    byGlyph.get(gid).push(code);
  }
  const taken = new Set();
  /** @type {[string, string[]][]} */
  const renamed = [];
  const nextSuffix = new Map(); // per name met twice, the first .N suffix not yet tried, so naming stays linear
  const glyphs = [];
  for (let gid = 0; gid < cff.outlines.length; gid++) {
    const contours = cff.outlines[gid];
    const codes = (byGlyph.get(gid) ?? []).sort((a, b) => a - b);
    let name = cff.names?.[gid] ?? (gid === 0 ? '.notdef' : codes.length ? codePointName(codes[0]) : cff.cids ? `cid${String(cff.cids[gid]).padStart(5, '0')}` : `glyph${gid}`);
    // A name met twice, or one the font model cannot hold as a key (__proto__), takes the next free
    // .N suffix, and the report names the change.
    if (taken.has(name) || RESERVED_NAMES.has(name)) {
      const was = name;
      let n = nextSuffix.get(was) ?? 1; while (taken.has(`${was}.${n}`)) n++;
      nextSuffix.set(was, n + 1); name = `${was}.${n}`;
      renamed.push([`${was === '__proto__' ? 'the glyph name __proto__, which a project cannot hold,' : `a second glyph named ${was}`} (glyph ${gid}) was opened as ${name}`, ['glyph name', String(gid)]]);
    }
    taken.add(name);
    glyphs.push({ name, unicodes: codes, width: widths[gid] ?? 0, contours });
    yield;
  }

  /** Each problem, and where it is. @type {[string, string[]][]} */
  const found = [
    ...cff.problems, ...cff.glyphProblems.map((p) => /** @type {[string, string[]]} */ ([`${glyphs[p.gid].name}: ${p.problem}`, ['glyph', String(p.gid)]])), ...renamed,
    ...(dropped ? [/** @type {[string, string[]]} */ ([`the cmap table maps ${dropped} code point${dropped === 1 ? '' : 's'} to glyphs the font does not have; they were left out`, ['cmap']])] : []),
  ];
  return {
    familyName: names.family || 'Untitled', styleName: names.style || 'Regular', unitsPerEm, metrics, glyphs,
    fingerprint: cff.fingerprint,
    report: {
      flavor: 'CFF',
      tables: [...tables.keys()],
      names: cff.names ? 'kept' : 'from cmap',
      ...(cff.cids ? { cid: true } : {}),
      notRead: [...tables.keys()].filter((t) => !READ.has(t)),
      problems: found.map(([problem]) => problem),
      about: found.map(([, about]) => about), // where each problem is: a table and what in it, or a glyph's number
    },
  };
}

// ---------------------------------------------------------------- tables

/** Bytes as one character each; a loop, not a spread, so a string of any length cannot overflow the stack. */
function latin1(bytes) {
  let s = '';
  for (let k = 0; k < bytes.length; k += 8192) s += String.fromCharCode.apply(null, bytes.slice(k, k + 8192));
  return s;
}

/** Advance widths by glyph id (hmtx: numberOfHMetrics pairs, the last advance repeated). */
function readWidths(hmtx, numberOfHMetrics, numGlyphs) {
  if (!numberOfHMetrics) throw new Error('The hhea table says the font has no horizontal metrics (numberOfHMetrics is 0), so no glyph has an advance width.');
  if (hmtx.byteLength < 4 * Math.min(numberOfHMetrics, numGlyphs)) throw new Error('The hmtx table is shorter than the hhea table says.');
  const out = [];
  for (let g = 0; g < numGlyphs; g++) out.push(hmtx.getUint16(4 * Math.min(g, numberOfHMetrics - 1)));
  return out;
}

/** A cmap read yields once a block of 4,096 code points (readFontSteps): a mask of the low bits. */
const CMAP_BLOCK = 4095;

/** Code points in Unicode, and so the most a cmap can map. */
const UNICODE_END = 0x10ffff;

/**
 * Code point -> glyph id, from the best Unicode subtable: format 12, else format 4. Code points past
 * U+10FFFF and glyph ids past numGlyphs are dropped; a subtable whose ranges overlap until they cover
 * more code points than Unicode has (format 12) or than the BMP has (format 4) is refused, so a
 * hostile range cannot run for seconds (OpenType 1.9.1, cmap formats 4 and 12, read 16 December 2026).
 * @returns {Generator<void, { map: Map<number, number>, dropped: number }, unknown>} code point -> glyph id, and how many were left out
 */
function* readCmap(b, numGlyphs) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = v.getUint16(2);
  const subs = [];
  for (let i = 0; i < n; i++) {
    const p = v.getUint16(4 + i * 8), e = v.getUint16(6 + i * 8), at = v.getUint32(8 + i * 8);
    const unicode = p === 0 || (p === 3 && (e === 1 || e === 10));
    if (unicode) subs.push({ at, format: v.getUint16(at) });
  }
  const out = new Map();
  let dropped = 0;
  const sub = subs.find((s) => s.format === 12) ?? subs.find((s) => s.format === 4);
  if (!sub) return { map: out, dropped };
  const at = sub.at;
  const tooMany = () => new Error('The cmap table maps more code points than there are; it is damaged.');
  if (sub.format === 12) {
    const groups = v.getUint32(at + 12);
    let seen = 0;
    for (let i = 0; i < groups; i++) {
      const g = at + 16 + i * 12, start = v.getUint32(g), end = Math.min(v.getUint32(g + 4), UNICODE_END), gid = v.getUint32(g + 8);
      if (start > end) continue;
      seen += end - start + 1;
      if (seen > UNICODE_END + 1) throw tooMany();
      for (let c = start; c <= end; c++) {
        if (!(c & CMAP_BLOCK)) yield;
        const id = gid + c - start;
        if (id >= numGlyphs) { dropped += end - c + 1; break; }
        out.set(c, id);
      }
    }
    return { map: out, dropped };
  }
  const segs = v.getUint16(at + 6) / 2;
  const ends = at + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
  let seen = 0;
  for (let s = 0; s < segs; s++) {
    const end = v.getUint16(ends + s * 2), start = v.getUint16(starts + s * 2);
    const delta = v.getInt16(deltas + s * 2), rangeAt = ranges + s * 2, range = v.getUint16(rangeAt);
    if (start <= end) seen += end - start + 1;
    if (seen > 0x10000) throw tooMany();
    for (let c = start; c <= end && c !== 0xffff; c++) {
      if (!(c & CMAP_BLOCK)) yield;
      let gid;
      if (!range) gid = (c + delta) & 0xffff;
      else {
        const g = v.getUint16(rangeAt + range + (c - start) * 2);
        gid = g ? (g + delta) & 0xffff : 0;
      }
      if (gid >= numGlyphs) dropped++;
      else if (gid) out.set(c, gid);
    }
  }
  return { map: out, dropped };
}

/** The name ids read: family and style (1, 2) and typographic family and style (16, 17). */
const NAME_IDS = new Set([1, 2, 16, 17]);

/**
 * Family and style from the name table: typographic names (16, 17) first, then 1 and 2; Windows
 * English first. A record is decoded only when its id is one of NAME_IDS and its rank beats the one
 * held, so at most three decodes an id, whatever the record count (OpenType 1.9.1, name table).
 */
function readNames(b) {
  if (!b) return { family: null, style: null };
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = v.getUint16(2), strings = v.getUint16(4);
  const found = new Map();
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    const platform = v.getUint16(r), lang = v.getUint16(r + 4), id = v.getUint16(r + 6);
    if (!NAME_IDS.has(id)) continue;
    const rank = platform === 3 ? (lang === 0x409 ? 3 : 2) : platform === 1 && lang === 0 ? 1 : 0;
    if (rank <= (found.get(id)?.rank ?? 0)) continue;
    const len = v.getUint16(r + 8), off = v.getUint16(r + 10);
    const raw = b.subarray(strings + off, strings + off + len);
    found.set(id, { text: platform === 3 ? utf16(raw) : latin1(raw), rank });
  }
  const pick = (...ids) => ids.map((id) => found.get(id)?.text).find(Boolean) ?? null;
  return { family: pick(16, 1), style: pick(17, 2) };
}

function utf16(raw) {
  let s = '';
  for (let i = 0; i + 1 < raw.length; i += 2) s += String.fromCharCode((raw[i] << 8) | raw[i + 1]);
  return s;
}

// ---------------------------------------------------------------- CFF

/**
 * Glyph names from the charset and outlines from the charstrings, by glyph id.
 * A CID-keyed font (TN 5176, section 18) is read through its Font DICTs: each glyph runs with its own Font DICT's
 * local subroutines (readCidLayout in cff.js, which bounds what the Font DICTs may cost), and its charset gives CIDs,
 * not names, so `names` is null and `cids` holds each glyph's CID.
 * @param {Uint8Array} b @param {number} numGlyphs @param {number} points the points the font may draw (pointBudget)
 * @param {number} [unitsPerEm] to tell a Font DICT's FontMatrix that scales its glyphs
 */
function* readCffGlyphs(b, numGlyphs, points, unitsPerEm = 1000) {
  if (b[0] !== 1) throw new Error(`This font's CFF table is version ${b[0]}; Stemma opens CFF version 1 so far.`);
  const names = readIndex(b, b[2]);
  const tops = readIndex(b, names.end);
  const strings = readIndex(b, tops.end);
  const gsubrs = readIndex(b, strings.end).items;
  if (tops.items.length !== 1) throw new Error('This CFF table holds more than one font; Stemma opens one font at a time.');
  const top = readDict(tops.items[0]);
  const get = (op) => top.find((e) => e.op === op)?.operands;
  const csAt = get(TOP.CharStrings)?.[0];
  if (csAt == null) throw new Error('This CFF table has no charstrings.');
  const charStrings = readIndex(b, csAt).items;
  if (charStrings.length !== numGlyphs) throw new Error(`The CFF table has ${charStrings.length} glyphs but maxp says ${numGlyphs}.`);
  const cid = get(TOP.ROS) || get(TOP.FDArray) ? readCidLayout(b, top, numGlyphs) : null;
  /** @type {Uint8Array[][]} local subroutines by Font DICT; a name-keyed font has one, from its Top DICT's Private */
  let subrsOf;
  if (cid) subrsOf = cid.fds.map((fd) => fd.subrs);
  else {
    const [privSize, privAt] = get(TOP.Private) ?? [0, 0];
    const priv = readDict(b.subarray(privAt, privAt + privSize));
    const subrsAt = priv.find((e) => e.op === PRIV.Subrs)?.operands[0];
    subrsOf = [subrsAt != null ? readIndex(b, privAt + subrsAt).items : []];
  }

  // Each string id is decoded once, and only up to the longest name a glyph may have, so a charset
  // that points every glyph at one long string costs one short decode, not one long copy a glyph.
  const decoded = new Map();
  let shortened = 0;
  const max = READ_LIMITS.nameLength;
  const text = (sid) => {
    if (sid < STANDARD_STRINGS.length) return STANDARD_STRINGS[sid];
    if (!decoded.has(sid)) {
      const raw = strings.items[sid - STANDARD_STRINGS.length] ?? new Uint8Array(0);
      decoded.set(sid, { name: latin1(raw.subarray(0, max)), long: raw.length > max });
    }
    const d = decoded.get(sid);
    if (d.long) shortened++;
    return d.name;
  };
  const charsetAt = get(TOP.charset)?.[0] ?? 0;
  // A CIDFont's charset maps glyphs to CIDs (readCidLayout refuses a predefined one, TN 5176, section 13).
  const cids = cid ? readCharset(b, charsetAt, numGlyphs) : null;
  // Charset 0 is the predefined ISOAdobe set; a predefined set names glyphs by position, so Stemma
  // names them from cmap instead (Expert sets 1 and 2 are for expert fonts and named the same way).
  const glyphNames = !cid && charsetAt > 2 ? readCharset(b, charsetAt, numGlyphs).map(text) : null;

  /** @type {[string, string[]][]} */
  const problems = [];
  // A Font DICT's FontMatrix scales its glyphs; the reader does not apply it (a stated limit).
  const em = 1 / unitsPerEm;
  if (cid?.fds.some((fd) => { const m = fd.dict.find((e) => e.op === TOP.FontMatrix)?.operands; return m && m.some((v, i) => Math.abs(v - [em, 0, 0, em, 0, 0][i]) > 1e-9); })) {
    problems.push(['a Font DICT scales its glyphs with its own FontMatrix; the outlines were read unscaled', ['CFF ', 'FontMatrix']]);
  }
  if (shortened) problems.push([`${shortened} glyph name${shortened === 1 ? ' was' : 's were'} longer than the ${max} characters OpenType allows and ${shortened === 1 ? 'was' : 'were'} shortened to ${max}`, ['CFF ', 'names']]);
  const total = fontBudget(numGlyphs), budget = { left: total, total, points, pointsTotal: points };
  const outlines = [];
  /** @type {{ gid: number, problem: string }[]} */
  const glyphProblems = [];
  let hash = 0;
  for (let gid = 0; gid < charStrings.length; gid++) {
    let contours;
    try { contours = charstringContours(charStrings[gid], gsubrs, subrsOf[cid ? cid.fdOf[gid] : 0], budget); } catch (err) {
      if (err instanceof FontBudgetError) throw err;
      // Named once the glyph has its final name (readFont), which may come from cmap.
      glyphProblems.push({ gid, problem: `${err.message}; opened empty` });
      contours = [];
    }
    hash = hashContours(hash, contours);
    outlines.push(contours);
    yield;
  }
  const fingerprint = { glyphs: numGlyphs, points: points - budget.points, operations: total - budget.left, hash };
  return { names: glyphNames, cids, outlines, problems, glyphProblems, fingerprint };
}

/**
 * A rolling hash of a glyph's outline after `h`: each contour's length, and each point's coordinates
 * in 1/65,536 units (a charstring's 16.16 numbers, so a fraction counts) and its type. Stemma's own
 * check, not a digest: two reads of one file must give the same numbers, so a reader that took
 * another branch on one machine shows up (readFontSteps' fingerprint).
 * @param {number} h @param {{ x: number, y: number, type?: string }[][]} contours
 */
function hashContours(h, contours) {
  const mix = (/** @type {number} */ v) => { h = (Math.imul(h, 0x01000193) ^ v) >>> 0; };
  mix(contours.length);
  for (const c of contours) {
    mix(c.length);
    for (const p of c) { mix(Math.round(p.x * 65536) | 0); mix(Math.round(p.y * 65536) | 0); mix(p.type === 'curve' ? 2 : p.type === 'line' ? 1 : 0); }
  }
  return h;
}

/** String ids by glyph id (glyph 0 is .notdef, string id 0). A charset that ends before it names every glyph is refused. */
function readCharset(b, at, n) {
  const sids = [0];
  const format = b[at];
  const short = () => new Error(`The CFF charset ends before it names all ${n} glyphs.`);
  let p = at + 1;
  if (format === 0) {
    if (p + 2 * (n - 1) > b.length) throw short();
    for (let g = 1; g < n; g++, p += 2) sids.push((b[p] << 8) | b[p + 1]);
    return sids;
  }
  if (format !== 1 && format !== 2) throw new Error(`The CFF charset is in format ${format}, which is not one of 0, 1, 2.`);
  const size = format === 1 ? 3 : 4;
  while (sids.length < n) {
    // Each range names at least one glyph, so the loop ends; past the table's end it would read
    // undefined and name none, forever.
    if (p + size > b.length) throw short();
    const first = (b[p] << 8) | b[p + 1];
    const left = format === 1 ? b[p + 2] : (b[p + 2] << 8) | b[p + 3];
    p += size;
    for (let k = 0; k <= left && sids.length < n; k++) sids.push(first + k);
  }
  return sids;
}

/** The subroutine bias of Type 2 charstrings (#5177, section 4.7). */
const bias = (subrs) => subrs.length < 1240 ? 107 : subrs.length < 33900 ? 1131 : 32768;

/**
 * Limits that keep a damaged or hostile charstring from running for long (#5177, Appendix B): at most
 * 48 numbers on the argument stack and subroutine calls nested 10 deep. The operator budgets are
 * Stemma's own: #5177 sets none, but a subroutine that calls another several times, ten levels down,
 * runs its operators fan-out^10 times. An operation is one number or operator read, subroutines
 * included. Inter Bold (2,926 glyphs) runs at most 342 in a glyph and 284,307 in all, so a glyph may
 * run 20,000 and a font 1,000 per glyph (at least a million, at most 20 million; 20 million take
 * under a second). A glyph past its budget opens empty and is named in the report; a font past its
 * budget is refused.
 */
export const CHARSTRING_LIMITS = { stack: 48, depth: 10, glyphOps: 20_000, opsPerGlyph: 1_000, fontOpsMin: 1_000_000, fontOpsMax: 20_000_000 };

/** The operations a font of n glyphs may run in all. @param {number} n */
const fontBudget = (n) => Math.min(CHARSTRING_LIMITS.fontOpsMax, Math.max(CHARSTRING_LIMITS.fontOpsMin, n * CHARSTRING_LIMITS.opsPerGlyph));

/**
 * One Type 2 charstring run to its contours, subroutines called in. Hints are read past and dropped.
 * Throws, with the reason, on what it cannot read: an operator it does not know (the arithmetic and
 * storage operators among them), too few or too many numbers on the stack, a missing subroutine,
 * calls nested too deep, a charstring past its budget, or an accented glyph built by endchar (seac).
 * @param {Uint8Array} cs
 * @param {Uint8Array[]} gsubrs
 * @param {Uint8Array[]} subrs
 * @param {{ left: number, total: number, points: number, pointsTotal: number }} [budget] operations
 *   and outline points the whole font may still run and draw, of their totals; shared across its glyphs
 * @returns {{ x: number, y: number, type?: 'line' | 'curve' }[][]}
 */
export function charstringContours(cs, gsubrs, subrs, budget = { left: CHARSTRING_LIMITS.fontOpsMin, total: CHARSTRING_LIMITS.fontOpsMin, points: READ_LIMITS.points.min, pointsTotal: READ_LIMITS.points.min }) {
  const contours = [];
  let path = null, x = 0, y = 0, stems = 0, widthSeen = false, ended = false, ops = 0;
  const stack = [];
  const moveTo = (dx, dy) => {
    close();
    draw(1);
    x += dx; y += dy;
    path = { start: { x, y }, segs: [] };
  };
  // Every point drawn is spent from the font's point budget as it is drawn, so a glyph cannot build
  // a large outline in memory before the budget is looked at.
  const draw = (n) => { budget.points -= n; if (budget.points < 0) throw new FontBudgetError(budget.pointsTotal, 'points'); };
  const lineTo = (dx, dy) => { draw(1); x += dx; y += dy; need().segs.push({ to: { x, y } }); };
  const curveTo = (a, b, c, d, e, f) => {
    draw(3);
    const c1 = { x: x + a, y: y + b }, c2 = { x: c1.x + c, y: c1.y + d };
    x = c2.x + e; y = c2.y + f;
    need().segs.push({ c1, c2, to: { x, y } });
  };
  const need = () => { if (!path) throw new Error('a drawing operator before the first move'); return path; };
  const close = () => { if (path?.segs.length) contours.push(contourPoints(path)); path = null; };
  // The first stack-clearing operator may carry the advance width as an extra first argument: one more
  // than the operator takes, so an odd count for an operator that takes an even number, and the reverse.
  const width = (even) => { if (!widthSeen) { widthSeen = true; if ((stack.length % 2 === 1) === even) stack.shift(); } };
  /** Stack underflow: an operator given fewer numbers than it takes. */
  const args = (n, name) => { if (stack.length < n) throw new Error(`${name} with ${stack.length} of the ${n} numbers it takes`); };
  const push = (v) => {
    if (stack.length >= CHARSTRING_LIMITS.stack) throw new Error(`more than ${CHARSTRING_LIMITS.stack} numbers on the argument stack`);
    stack.push(v);
  };

  const run = (b, level) => {
    for (let i = 0; i < b.length && !ended;) {
      if (++ops > CHARSTRING_LIMITS.glyphOps) throw new Error(`more than ${CHARSTRING_LIMITS.glyphOps} operations in one glyph`);
      if (--budget.left < 0) throw new FontBudgetError(budget.total);
      const v = b[i];
      const size = v === 28 ? 3 : v === 255 ? 5 : v >= 247 && v <= 254 ? 2 : v === 12 ? 2 : 1;
      if (i + size > b.length) throw new Error('a number or operator cut off at the end of a charstring');
      if (v === 28) { push(((b[i + 1] << 24) >> 16) | b[i + 2]); i += 3; continue; }
      if (v === 255) { push(((b[i + 1] << 24) | (b[i + 2] << 16) | (b[i + 3] << 8) | b[i + 4]) / 65536); i += 5; continue; }
      if (v >= 32 && v <= 246) { push(v - 139); i += 1; continue; }
      if (v >= 247 && v <= 250) { push((v - 247) * 256 + b[i + 1] + 108); i += 2; continue; }
      if (v >= 251 && v <= 254) { push(-(v - 251) * 256 - b[i + 1] - 108); i += 2; continue; }
      i += 1;
      switch (v) {
        case 1: case 3: case 18: case 23: // hstem, vstem, hstemhm, vstemhm
          width(true); stems += stack.length >> 1; stack.length = 0; break;
        case 19: case 20: // hintmask, cntrmask: an implied vstemhm first, then the mask bytes
          width(true); stems += stack.length >> 1; stack.length = 0; i += (stems + 7) >> 3; break;
        case 21: width(true); args(2, 'rmoveto'); moveTo(stack[0], stack[1]); stack.length = 0; break; // rmoveto
        case 22: width(false); args(1, 'hmoveto'); moveTo(stack[0], 0); stack.length = 0; break; // hmoveto
        case 4: width(false); args(1, 'vmoveto'); moveTo(0, stack[0]); stack.length = 0; break; // vmoveto
        case 5: args(2, 'rlineto'); for (let k = 0; k + 1 < stack.length; k += 2) lineTo(stack[k], stack[k + 1]); stack.length = 0; break; // rlineto
        case 6: case 7: { // hlineto, vlineto: alternating
          args(1, v === 6 ? 'hlineto' : 'vlineto');
          let horizontal = v === 6;
          for (const d of stack) { if (horizontal) lineTo(d, 0); else lineTo(0, d); horizontal = !horizontal; }
          stack.length = 0; break;
        }
        case 8: args(6, 'rrcurveto'); for (let k = 0; k + 5 < stack.length; k += 6) curveTo(...stack.slice(k, k + 6)); stack.length = 0; break; // rrcurveto
        case 24: { // rcurveline
          args(8, 'rcurveline');
          let k = 0;
          for (; k + 7 < stack.length; k += 6) curveTo(...stack.slice(k, k + 6));
          lineTo(stack[k], stack[k + 1]); stack.length = 0; break;
        }
        case 25: { // rlinecurve
          args(8, 'rlinecurve');
          let k = 0;
          for (; k + 7 < stack.length; k += 2) lineTo(stack[k], stack[k + 1]);
          curveTo(...stack.slice(k, k + 6)); stack.length = 0; break;
        }
        case 26: { // vvcurveto
          args(4, 'vvcurveto');
          let k = 0, dx1 = 0;
          if (stack.length % 2) dx1 = stack[k++];
          for (; k + 3 < stack.length; k += 4) { curveTo(dx1, stack[k], stack[k + 1], stack[k + 2], 0, stack[k + 3]); dx1 = 0; }
          stack.length = 0; break;
        }
        case 27: { // hhcurveto
          args(4, 'hhcurveto');
          let k = 0, dy1 = 0;
          if (stack.length % 2) dy1 = stack[k++];
          for (; k + 3 < stack.length; k += 4) { curveTo(stack[k], dy1, stack[k + 1], stack[k + 2], stack[k + 3], 0); dy1 = 0; }
          stack.length = 0; break;
        }
        case 30: case 31: { // vhcurveto, hvcurveto: alternating; the last curve may take a fifth argument
          args(4, v === 30 ? 'vhcurveto' : 'hvcurveto');
          let horizontal = v === 31;
          for (let k = 0; k + 3 < stack.length; k += 4) {
            const last = stack.length - k === 5 ? stack[k + 4] : 0;
            if (horizontal) curveTo(stack[k], 0, stack[k + 1], stack[k + 2], last, stack[k + 3]);
            else curveTo(0, stack[k], stack[k + 1], stack[k + 2], stack[k + 3], last);
            horizontal = !horizontal;
          }
          stack.length = 0; break;
        }
        case 10: case 29: { // callsubr, callgsubr
          args(1, v === 10 ? 'callsubr' : 'callgsubr');
          const list = v === 10 ? subrs : gsubrs;
          const n = stack.pop() + bias(list);
          if (!list[n]) throw new Error(`a call to subroutine ${n}, which the font does not have`);
          if (level + 1 > CHARSTRING_LIMITS.depth) throw new Error(`subroutines nested more than ${CHARSTRING_LIMITS.depth} deep`);
          run(list[n], level + 1); break;
        }
        case 11: return; // return
        case 14: // endchar
          width(true);
          if (stack.length >= 4) throw new Error('an accented glyph built with endchar (seac), which Stemma does not read');
          close(); ended = true; break;
        case 12: {
          const op = b[i++];
          const s = stack;
          if (op === 35) { args(13, 'flex'); curveTo(s[0], s[1], s[2], s[3], s[4], s[5]); curveTo(s[6], s[7], s[8], s[9], s[10], s[11]); } // flex
          else if (op === 34) { args(7, 'hflex'); curveTo(s[0], 0, s[1], s[2], s[3], 0); curveTo(s[4], 0, s[5], -s[2], s[6], 0); } // hflex
          else if (op === 36) { args(9, 'hflex1'); curveTo(s[0], s[1], s[2], s[3], s[4], 0); curveTo(s[5], 0, s[6], s[7], s[8], -(s[1] + s[3] + s[7])); } // hflex1
          else if (op === 37) { // flex1
            args(11, 'flex1');
            const dx = s[0] + s[2] + s[4] + s[6] + s[8], dy = s[1] + s[3] + s[5] + s[7] + s[9];
            curveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
            if (Math.abs(dx) > Math.abs(dy)) curveTo(s[6], s[7], s[8], s[9], s[10], -dy);
            else curveTo(s[6], s[7], s[8], s[9], -dx, s[10]);
          } else throw new Error(`the charstring operator 12 ${op}, which Stemma does not read`);
          stack.length = 0; break;
        }
        default: throw new Error(`the charstring operator ${v}, which Stemma does not read`);
      }
    }
  };
  run(cs, 0);
  close();
  return contours;
}

/**
 * The whole font ran past a budget (fontBudget, pointBudget): refused, not opened glyph by glyph. At the
 * points' ceiling the font may be a sound one that is larger than Stemma opens, so the message says that.
 */
export class FontBudgetError extends Error {
  /** @param {number} total @param {'operations' | 'points'} [what] */
  constructor(total, what = 'operations') {
    super(what === 'points' && total >= READ_LIMITS.points.max
      ? `The font's outlines draw more than ${total} points in all, the most Stemma opens in one font so far. Open a version of it with fewer glyphs.`
      : what === 'points'
      ? `The font's outlines draw more than ${total} points in all, more than a font of its size holds; it may be built to exhaust a reader's memory, so Stemma does not open it.`
      : `The font's charstrings run more than ${total} operations in all; it may be built to stall a reader, so Stemma does not open it.`);
  }
}

/** A closed contour's points in UFO order: the start point typed by the segment that closes the contour. */
function contourPoints({ start, segs }) {
  const last = segs[segs.length - 1].to;
  // A contour that draws back to its start ends with that segment; otherwise a line closes it.
  const closing = Math.abs(last.x - start.x) < 1e-9 && Math.abs(last.y - start.y) < 1e-9 ? segs.pop() : null;
  const points = [{ ...start, type: closing?.c1 ? 'curve' : 'line' }];
  for (const s of segs) {
    if (s.c1) points.push({ ...s.c1 }, { ...s.c2 }, { ...s.to, type: 'curve' });
    else points.push({ ...s.to, type: 'line' });
  }
  if (closing?.c1) points.push({ ...closing.c1 }, { ...closing.c2 });
  return points;
}
