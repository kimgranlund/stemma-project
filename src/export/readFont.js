// A compiled font read back into editable data: the first slice of opening compiled fonts
// (docs/design/opening-compiled-fonts.md), a static CFF-flavoured OpenType font (.otf).
//
//   readOpenTypeFont(bytes) -> { familyName, styleName, unitsPerEm, metrics, glyphs, report }
//     glyphs: [{ name, unicodes, width, contours }] in glyph id order; a contour is its points in
//     UFO order (on-curve points typed 'line' or 'curve', off-curve points untyped), closed.
//     report: { flavor, tables, names, notRead } — what the store's import report says.
//
// Read: head, hhea, hmtx, maxp, cmap (the Unicode subtables), name, OS/2, post, and the CFF table:
// its charset (glyph names) and its Type 2 charstrings with global and local subroutines.
// Not read in this slice, and named in the report: TrueType outlines, GPOS and GDEF (kerning and
// mark anchors), GSUB, hints, and every other table.
//
// Sources, read 15 December 2026: OpenType 1.9.1 (https://learn.microsoft.com/en-us/typography/opentype/spec/,
// the head, hhea, hmtx, maxp, cmap, name, OS/2 and post chapters); Adobe Technical Note #5176, The Compact
// Font Format Specification, and #5177, The Type 2 Charstring Format, as cited in src/export/cff.js.

import { readSfnt } from './sfnt.js';
import { readIndex, readDict, PRIV } from './cff.js';
import { STANDARD_STRINGS } from './cffStrings.js';

/** Top DICT operators this reader needs (two-byte ones as 1200 + b1). */
const TOP = { charset: 15, Encoding: 16, CharStrings: 17, Private: 18, ROS: 1230, FDArray: 1236 };
/** Tables read here; any other table in the font is listed in the report as not read. */
const READ = new Set(['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'name', 'OS/2', 'post', 'CFF ']);

/**
 * @param {Uint8Array} bytes
 */
export function readOpenTypeFont(bytes) {
  const { flavor, tables } = readSfnt(bytes);
  if (flavor !== 'OTTO') throw new Error('This font has TrueType outlines (.ttf); Stemma opens CFF-flavoured .otf fonts so far.');
  for (const tag of ['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'CFF ']) if (!tables.has(tag)) throw new Error(`This font has no ${tag.trim()} table, so it cannot be opened.`);
  const view = (tag) => { const b = tables.get(tag); return b ? new DataView(b.buffer, b.byteOffset, b.byteLength) : null; };

  const head = view('head'), hhea = view('hhea'), maxp = view('maxp'), os2 = view('OS/2'), post = view('post');
  const unitsPerEm = head.getUint16(18);
  const numGlyphs = maxp.getUint16(4);
  const widths = readWidths(view('hmtx'), hhea.getUint16(34), numGlyphs);
  const unicodes = readCmap(tables.get('cmap'));
  const names = readNames(tables.get('name'));
  const cff = readCffGlyphs(tables.get('CFF '), numGlyphs);

  const metrics = {
    ascender: os2 && os2.byteLength >= 72 ? os2.getInt16(68) : hhea.getInt16(4),
    descender: os2 && os2.byteLength >= 72 ? os2.getInt16(70) : hhea.getInt16(6),
    xHeight: os2 && os2.getUint16(0) >= 2 && os2.byteLength >= 90 ? os2.getInt16(86) : null,
    capHeight: os2 && os2.getUint16(0) >= 2 && os2.byteLength >= 90 ? os2.getInt16(88) : null,
    italicAngle: post ? post.getInt32(4) / 65536 : 0,
  };

  // Glyph names: the CFF charset's, as Glyphs keeps the file's own names on request; a font without
  // a charset gets uniXXXX names from cmap, and glyphN for glyphs no code point maps to.
  const byGlyph = new Map();
  for (const [code, gid] of unicodes) {
    if (!byGlyph.has(gid)) byGlyph.set(gid, []);
    byGlyph.get(gid).push(code);
  }
  const taken = new Set();
  const glyphs = cff.outlines.map((contours, gid) => {
    const codes = (byGlyph.get(gid) ?? []).sort((a, b) => a - b);
    let name = cff.names?.[gid] ?? (gid === 0 ? '.notdef' : codes.length ? `uni${codes[0].toString(16).toUpperCase().padStart(4, '0')}` : `glyph${gid}`);
    if (taken.has(name)) { let n = 1; while (taken.has(`${name}.${n}`)) n++; name = `${name}.${n}`; }
    taken.add(name);
    return { name, unicodes: codes, width: widths[gid] ?? 0, contours };
  });

  return {
    familyName: names.family || 'Untitled', styleName: names.style || 'Regular', unitsPerEm, metrics, glyphs,
    report: {
      flavor: 'CFF',
      tables: [...tables.keys()],
      names: cff.names ? 'kept' : 'from cmap',
      notRead: [...tables.keys()].filter((t) => !READ.has(t)),
      problems: cff.problems,
    },
  };
}

// ---------------------------------------------------------------- tables

/** Advance widths by glyph id (hmtx: numberOfHMetrics pairs, the last advance repeated). */
function readWidths(hmtx, numberOfHMetrics, numGlyphs) {
  const out = [];
  for (let g = 0; g < numGlyphs; g++) out.push(hmtx.getUint16(4 * Math.min(g, numberOfHMetrics - 1)));
  return out;
}

/** Code point -> glyph id, from the best Unicode subtable: format 12, else format 4. */
function readCmap(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = v.getUint16(2);
  const subs = [];
  for (let i = 0; i < n; i++) {
    const p = v.getUint16(4 + i * 8), e = v.getUint16(6 + i * 8), at = v.getUint32(8 + i * 8);
    const unicode = p === 0 || (p === 3 && (e === 1 || e === 10));
    if (unicode) subs.push({ at, format: v.getUint16(at) });
  }
  const out = new Map();
  const sub = subs.find((s) => s.format === 12) ?? subs.find((s) => s.format === 4);
  if (!sub) return out;
  const at = sub.at;
  if (sub.format === 12) {
    const groups = v.getUint32(at + 12);
    for (let i = 0; i < groups; i++) {
      const g = at + 16 + i * 12, start = v.getUint32(g), end = v.getUint32(g + 4), gid = v.getUint32(g + 8);
      for (let c = start; c <= end; c++) out.set(c, gid + c - start);
    }
    return out;
  }
  const segs = v.getUint16(at + 6) / 2;
  const ends = at + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
  for (let s = 0; s < segs; s++) {
    const end = v.getUint16(ends + s * 2), start = v.getUint16(starts + s * 2);
    const delta = v.getInt16(deltas + s * 2), rangeAt = ranges + s * 2, range = v.getUint16(rangeAt);
    for (let c = start; c <= end && c !== 0xffff; c++) {
      let gid;
      if (!range) gid = (c + delta) & 0xffff;
      else {
        const g = v.getUint16(rangeAt + range + (c - start) * 2);
        gid = g ? (g + delta) & 0xffff : 0;
      }
      if (gid) out.set(c, gid);
    }
  }
  return out;
}

/** Family and style from the name table: typographic names (16, 17) first, then 1 and 2; Windows English first. */
function readNames(b) {
  if (!b) return { family: null, style: null };
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = v.getUint16(2), strings = v.getUint16(4);
  const found = new Map();
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    const platform = v.getUint16(r), lang = v.getUint16(r + 4), id = v.getUint16(r + 6), len = v.getUint16(r + 8), off = v.getUint16(r + 10);
    const raw = b.subarray(strings + off, strings + off + len);
    let text = null, rank = 0;
    if (platform === 3) { text = utf16(raw); rank = lang === 0x409 ? 3 : 2; } else if (platform === 1 && lang === 0) { text = String.fromCharCode(...raw); rank = 1; }
    if (text != null && (found.get(id)?.rank ?? 0) < rank) found.set(id, { text, rank });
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

/** Glyph names from the charset and outlines from the charstrings, by glyph id. */
function readCffGlyphs(b, numGlyphs) {
  if (b[0] !== 1) throw new Error(`This font's CFF table is version ${b[0]}; Stemma opens CFF version 1 so far.`);
  const names = readIndex(b, b[2]);
  const tops = readIndex(b, names.end);
  const strings = readIndex(b, tops.end);
  const gsubrs = readIndex(b, strings.end).items;
  if (tops.items.length !== 1) throw new Error('This CFF table holds more than one font; Stemma opens one font at a time.');
  const top = readDict(tops.items[0]);
  const get = (op) => top.find((e) => e.op === op)?.operands;
  if (get(TOP.ROS) || get(TOP.FDArray)) throw new Error('This is a CID-keyed CFF font; Stemma does not open those yet.');
  const csAt = get(TOP.CharStrings)?.[0];
  if (csAt == null) throw new Error('This CFF table has no charstrings.');
  const charStrings = readIndex(b, csAt).items;
  if (charStrings.length !== numGlyphs) throw new Error(`The CFF table has ${charStrings.length} glyphs but maxp says ${numGlyphs}.`);
  const [privSize, privAt] = get(TOP.Private) ?? [0, 0];
  const priv = readDict(b.subarray(privAt, privAt + privSize));
  const subrsAt = priv.find((e) => e.op === PRIV.Subrs)?.operands[0];
  const subrs = subrsAt != null ? readIndex(b, privAt + subrsAt).items : [];

  const text = (sid) => sid < STANDARD_STRINGS.length ? STANDARD_STRINGS[sid] : String.fromCharCode(...(strings.items[sid - STANDARD_STRINGS.length] ?? []));
  const charsetAt = get(TOP.charset)?.[0] ?? 0;
  // Charset 0 is the predefined ISOAdobe set; a predefined set names glyphs by position, so Stemma
  // names them from cmap instead (Expert sets 1 and 2 are for expert fonts and named the same way).
  const glyphNames = charsetAt > 2 ? readCharset(b, charsetAt, numGlyphs).map(text) : null;

  const problems = [];
  const outlines = charStrings.map((cs, gid) => {
    try { return charstringContours(cs, gsubrs, subrs); } catch (err) {
      problems.push(`${glyphNames?.[gid] ?? `glyph ${gid}`}: ${err.message}; opened empty`);
      return [];
    }
  });
  return { names: glyphNames, outlines, problems };
}

/** String ids by glyph id (glyph 0 is .notdef, string id 0). */
function readCharset(b, at, n) {
  const sids = [0];
  const format = b[at];
  let p = at + 1;
  if (format === 0) {
    for (let g = 1; g < n; g++, p += 2) sids.push((b[p] << 8) | b[p + 1]);
    return sids;
  }
  if (format !== 1 && format !== 2) throw new Error(`The CFF charset is in format ${format}, which is not one of 0, 1, 2.`);
  while (sids.length < n) {
    const first = (b[p] << 8) | b[p + 1];
    const left = format === 1 ? b[p + 2] : (b[p + 2] << 8) | b[p + 3];
    p += format === 1 ? 3 : 4;
    for (let k = 0; k <= left && sids.length < n; k++) sids.push(first + k);
  }
  return sids;
}

/** The subroutine bias of Type 2 charstrings (#5177, section 4.7). */
const bias = (subrs) => subrs.length < 1240 ? 107 : subrs.length < 33900 ? 1131 : 32768;

/**
 * One Type 2 charstring run to its contours, subroutines called in. Hints are read past and dropped.
 * @returns {{ x: number, y: number, type?: 'line' | 'curve' }[][]}
 */
export function charstringContours(cs, gsubrs, subrs) {
  const contours = [];
  let path = null, x = 0, y = 0, stems = 0, widthSeen = false, ended = false, depth = 0;
  const stack = [];
  const moveTo = (dx, dy) => {
    close();
    x += dx; y += dy;
    path = { start: { x, y }, segs: [] };
  };
  const lineTo = (dx, dy) => { x += dx; y += dy; need().segs.push({ to: { x, y } }); };
  const curveTo = (a, b, c, d, e, f) => {
    const c1 = { x: x + a, y: y + b }, c2 = { x: c1.x + c, y: c1.y + d };
    x = c2.x + e; y = c2.y + f;
    need().segs.push({ c1, c2, to: { x, y } });
  };
  const need = () => { if (!path) throw new Error('a drawing operator before the first move'); return path; };
  const close = () => { if (path?.segs.length) contours.push(contourPoints(path)); path = null; };
  // The first stack-clearing operator may carry the advance width as an extra first argument: one more
  // than the operator takes, so an odd count for an operator that takes an even number, and the reverse.
  const width = (even) => { if (!widthSeen) { widthSeen = true; if ((stack.length % 2 === 1) === even) stack.shift(); } };

  const run = (b) => {
    if (++depth > 10) throw new Error('subroutines nested more than 10 deep');
    for (let i = 0; i < b.length && !ended;) {
      const v = b[i];
      if (v === 28) { stack.push(((b[i + 1] << 24) >> 16) | b[i + 2]); i += 3; continue; }
      if (v === 255) { stack.push(((b[i + 1] << 24) | (b[i + 2] << 16) | (b[i + 3] << 8) | b[i + 4]) / 65536); i += 5; continue; }
      if (v >= 32 && v <= 246) { stack.push(v - 139); i += 1; continue; }
      if (v >= 247 && v <= 250) { stack.push((v - 247) * 256 + b[i + 1] + 108); i += 2; continue; }
      if (v >= 251 && v <= 254) { stack.push(-(v - 251) * 256 - b[i + 1] - 108); i += 2; continue; }
      i += 1;
      switch (v) {
        case 1: case 3: case 18: case 23: // hstem, vstem, hstemhm, vstemhm
          width(true); stems += stack.length >> 1; stack.length = 0; break;
        case 19: case 20: // hintmask, cntrmask: an implied vstemhm first, then the mask bytes
          width(true); stems += stack.length >> 1; stack.length = 0; i += (stems + 7) >> 3; break;
        case 21: width(true); moveTo(stack[0], stack[1]); stack.length = 0; break; // rmoveto
        case 22: width(false); moveTo(stack[0], 0); stack.length = 0; break; // hmoveto
        case 4: width(false); moveTo(0, stack[0]); stack.length = 0; break; // vmoveto
        case 5: for (let k = 0; k + 1 < stack.length; k += 2) lineTo(stack[k], stack[k + 1]); stack.length = 0; break; // rlineto
        case 6: case 7: { // hlineto, vlineto: alternating
          let horizontal = v === 6;
          for (const d of stack) { if (horizontal) lineTo(d, 0); else lineTo(0, d); horizontal = !horizontal; }
          stack.length = 0; break;
        }
        case 8: for (let k = 0; k + 5 < stack.length; k += 6) curveTo(...stack.slice(k, k + 6)); stack.length = 0; break; // rrcurveto
        case 24: { // rcurveline
          let k = 0;
          for (; k + 7 < stack.length; k += 6) curveTo(...stack.slice(k, k + 6));
          lineTo(stack[k], stack[k + 1]); stack.length = 0; break;
        }
        case 25: { // rlinecurve
          let k = 0;
          for (; k + 7 < stack.length; k += 2) lineTo(stack[k], stack[k + 1]);
          curveTo(...stack.slice(k, k + 6)); stack.length = 0; break;
        }
        case 26: { // vvcurveto
          let k = 0, dx1 = 0;
          if (stack.length % 2) dx1 = stack[k++];
          for (; k + 3 < stack.length; k += 4) { curveTo(dx1, stack[k], stack[k + 1], stack[k + 2], 0, stack[k + 3]); dx1 = 0; }
          stack.length = 0; break;
        }
        case 27: { // hhcurveto
          let k = 0, dy1 = 0;
          if (stack.length % 2) dy1 = stack[k++];
          for (; k + 3 < stack.length; k += 4) { curveTo(stack[k], dy1, stack[k + 1], stack[k + 2], stack[k + 3], 0); dy1 = 0; }
          stack.length = 0; break;
        }
        case 30: case 31: { // vhcurveto, hvcurveto: alternating; the last curve may take a fifth argument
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
          const list = v === 10 ? subrs : gsubrs;
          const n = stack.pop() + bias(list);
          if (!list[n]) throw new Error(`a call to subroutine ${n}, which the font does not have`);
          run(list[n]); break;
        }
        case 11: depth--; return; // return
        case 14: // endchar
          width(true);
          if (stack.length >= 4) throw new Error('an accented glyph built with endchar (seac), which Stemma does not read');
          close(); ended = true; break;
        case 12: {
          const op = b[i++];
          const s = stack;
          if (op === 35) { curveTo(s[0], s[1], s[2], s[3], s[4], s[5]); curveTo(s[6], s[7], s[8], s[9], s[10], s[11]); } // flex
          else if (op === 34) { curveTo(s[0], 0, s[1], s[2], s[3], 0); curveTo(s[4], 0, s[5], -s[2], s[6], 0); } // hflex
          else if (op === 36) { curveTo(s[0], s[1], s[2], s[3], s[4], 0); curveTo(s[5], 0, s[6], s[7], s[8], -(s[1] + s[3] + s[7])); } // hflex1
          else if (op === 37) { // flex1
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
    depth--;
  };
  run(cs);
  close();
  return contours;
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
