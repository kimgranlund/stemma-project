// CID-keyed CFF tables built by hand, for the open tests (issue #495; test/openFont.test.js, test/fontImport.test.js):
// a CIDFont per TN 5176, sections 18 and 19 (read 18 December 2026): Top DICT with ROS first, a charset of CIDs,
// FDSelect, CharStrings, and an FDArray of Font DICTs, each with its Private DICT and local Subrs. Offsets are in the
// 5-byte form, so the layout is one pass. withCff drops a table into craftedFont's 12-glyph .otf.
import assert from 'node:assert/strict';
import { writeIndex, dictEntry, concat, encodeCharString } from '../../src/export/cff.js';
import { readSfnt, writeSfnt } from '../../src/export/sfnt.js';
import { craftedFont } from './craftedFont.js';

/** @param {{ charStrings: Uint8Array[], fdSelect: Uint8Array, fds: { subrs?: Uint8Array[], dict?: Uint8Array[], priv?: Uint8Array }[], charset?: Uint8Array | null, top?: (at: Record<string, number>) => Uint8Array[] }} spec */
export function cidCff({ charStrings, fdSelect, fds, charset, top }) {
  const n = charStrings.length;
  const cs = charset === undefined ? concat([Uint8Array.of(0), ...Array.from({ length: n - 1 }, (_, i) => Uint8Array.of((i + 1) >> 8, (i + 1) & 255))]) : charset;
  const names = writeIndex([new TextEncoder().encode('CidTest')]);
  const strings = writeIndex(['Adobe', 'Identity'].map((s) => new TextEncoder().encode(s)));
  const gsubrs = writeIndex([]);
  const csIndex = writeIndex(charStrings);
  const topOf = (at) => (top ? top(at) : [
    dictEntry(1230, [391, 392, 0]),
    ...(cs ? [dictEntry(15, [at.charset], { long: [true] })] : []),
    dictEntry(1234, [n]),
    dictEntry(17, [at.cs], { long: [true] }),
    dictEntry(1236, [at.fdArray], { long: [true] }),
    dictEntry(1237, [at.fdSelect], { long: [true] }),
  ]);
  // Each Font DICT's Private sits right after the FDArray, with its Subrs INDEX right after it (Subrs offset = its size).
  const privBody = (fd) => fd.priv ?? (fd.subrs ? dictEntry(19, [0], { long: [true] }) : new Uint8Array(0));
  const privOf = (fd) => { const body = privBody(fd); return fd.subrs && !fd.priv ? concat([body.slice(0, -6), dictEntry(19, [body.length], { long: [true] })]) : body; };
  const zero = { charset: 0, cs: 0, fdArray: 0, fdSelect: 0 };
  const topLen = writeIndex([concat(topOf(zero))]).length;
  const head = 4 + names.length + topLen + strings.length + gsubrs.length;
  const at = { charset: head, fdSelect: head + (cs?.length ?? 0) };
  at.cs = at.fdSelect + fdSelect.length;
  at.fdArray = at.cs + csIndex.length;
  const fdDicts = (privAts) => fds.map((fd, i) => concat([...(fd.dict ?? []), dictEntry(18, [privOf(fd).length, privAts[i]], { long: [true, true] })]));
  const fdIndexLen = writeIndex(fdDicts(fds.map(() => 0))).length;
  let p = at.fdArray + fdIndexLen;
  const privAts = [], tail = [];
  for (const fd of fds) { privAts.push(p); const body = privOf(fd); const subrs = fd.subrs ? writeIndex(fd.subrs) : new Uint8Array(0); tail.push(body, subrs); p += body.length + subrs.length; }
  const topIndex = writeIndex([concat(topOf(at))]);
  assert.equal(topIndex.length, topLen);
  return concat([Uint8Array.of(1, 0, 4, 4), names, topIndex, strings, gsubrs, cs ?? new Uint8Array(0), fdSelect, csIndex, writeIndex(fdDicts(privAts)), ...tail]);
}

/** FDSelect format 3 from [first glyph, Font DICT] ranges and the glyph count. @param {[number, number][]} ranges @param {number} n */
export const fdSelect3 = (ranges, n) => Uint8Array.from([3, ranges.length >> 8, ranges.length & 255, ...ranges.flatMap(([g, fd]) => [g >> 8, g & 255, fd]), n >> 8, n & 255]);
/** A square of side s drawn by local subroutine 0 of its Font DICT, called by its biased number. */
export const square = (s) => encodeCharString([s, 0, { op: 5 }, 0, s, { op: 5 }, -s, 0, { op: 5 }, { op: 11 }]);
export const callsSubr0 = (bias) => encodeCharString([0, 0, { op: 21 }, -bias, { op: 10 }, { op: 14 }]);
export const NOTDEF = encodeCharString([{ op: 14 }]);
let crafted12;
/** craftedFont's 12-glyph .otf with its CFF table replaced. @param {Uint8Array} cff */
export async function withCff(cff) {
  crafted12 ??= await craftedFont({ count: 12, contours: 1, segments: 1 });
  const tables = Object.fromEntries(readSfnt(crafted12).tables);
  tables['CFF '] = cff;
  return writeSfnt(tables, 'OTTO');
}
/**
 * Two Font DICTs whose subroutine 0 draws a different square: FD 0 holds 1,300 subroutines (bias 1,131), FD 1 five
 * (bias 107); every other subroutine draws a 7-unit line, so a glyph read through the wrong Font DICT draws the wrong
 * shape or fails. Glyph g's charstring calls its own Font DICT's subroutine 0.
 * @param {number[]} fdOf the Font DICT of each glyph, glyph 0 included
 */
export function twoFdCff(fdOf, fdSelect) {
  const filler = encodeCharString([7, 0, { op: 5 }, { op: 11 }]);
  const fds = [{ subrs: [square(100), ...Array(1299).fill(filler)] }, { subrs: [square(200), ...Array(4).fill(filler)] }];
  const charStrings = fdOf.map((fd, g) => (g === 0 ? NOTDEF : callsSubr0(fd === 0 ? 1131 : 107)));
  return cidCff({ charStrings, fdSelect, fds });
}
