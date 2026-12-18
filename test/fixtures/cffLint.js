// Structure checks on a CFF table, for a hinted CID-keyed .otf that OTS and fontTools could not be run on here
// (issue #494; Kim chose to close it on stand-in checks, 18 December 2026). Written from the specs and from OTS, not from
// src/export/cff.js, so the table is checked by code that does not share the writer's mistakes.
//
//   cffLint(table, { hinted }) -> ['rule: detail', ...]   empty when every rule holds
//   cffLayout(table)            -> where the Top DICT, Font DICT and Private sit, for the tests that break them
//
// Each rule has a name, and test/manyGlyphs.test.js breaks the hinted table once per rule and expects that name.
// Rules OTS applies, read in OTS src/cff.cc and src/cff_charstring.cc on GitHub (main, 18 December 2026; the repo's
// records pin OTS 9.2.0 for the unhinted fonts it passed): ros-operands, ros-first, ros-strings, private-operands,
// private-inside, fdselect, one-operand, stemsnap-empty, blues-even, hint-order, stem-parity, stem-count (96 stems,
// kMaxNumberOfStemHints; also Adobe TN 5177, Appendix B), stack-depth (48 arguments, TN 5177 Appendix B), endchar (a
// charstring ends with endchar). hint-order is OTS main's (hint_state); OTS 9.2.0, which scripts/check-fonts.py runs,
// passes a stem out of order (Fable's review of PR #534, 18 December 2026).
// Rules of the specs and of Stemma's own layout, not OTS's: cid-top-private (TN 5176, section 18: a CIDFont's
// Private DICTs are in its Font DICTs), private-empty (a hinted font's Private holds its hint values), private-placed
// (Stemma writes the Private last, so it ends where the table ends), blues-ascending and stemsnap-max (the Type 1
// Font Format, chapter 5: zones in ascending order, at most 12 StemSnap values), private-order (ascending operators,
// as makeotf writes them and Stemma's autohinter sorts them). Specs: Adobe TN 5176 (4 December 2003) and TN 5177
// (16 March 2000), read 15 and 18 December 2026.

const STRINGS_STANDARD = 391;

function index(b, at) {
  const n = (b[at] << 8) | b[at + 1];
  if (!n) return { items: [], at, end: at + 2 };
  const os = b[at + 2], off = (i) => { let v = 0; for (let k = 0; k < os; k++) v = v * 256 + b[at + 3 + i * os + k]; return v; };
  const base = at + 2 + (n + 1) * os;
  // base is the byte before the data, as offsets start at 1 (TN 5176, section 5).
  return { items: Array.from({ length: n }, (_, i) => ({ at: base + off(i), bytes: b.subarray(base + off(i), base + off(i + 1)) })), at, end: base + off(n) };
}

/** A DICT as [op, operands] in order (two-byte operators as 1200 + b1); a real operand reads as NaN. */
function dict(d) {
  const out = []; let ops = [];
  for (let i = 0; i < d.length;) {
    const v = d[i];
    if (v <= 21) { const op = v === 12 ? 1200 + d[++i] : v; i++; out.push([op, ops]); ops = []; }
    else if (v === 28) { ops.push((d[i + 1] << 24 >> 16) | d[i + 2]); i += 3; }
    else if (v === 29) { ops.push((d[i + 1] << 24) | (d[i + 2] << 16) | (d[i + 3] << 8) | d[i + 4]); i += 5; }
    else if (v === 30) { i++; while (i < d.length && (d[i] & 15) !== 15 && (d[i] >> 4) !== 15) i++; i++; ops.push(NaN); }
    else if (v <= 246) { ops.push(v - 139); i++; }
    else if (v <= 250) { ops.push((v - 247) * 256 + d[i + 1] + 108); i += 2; }
    else { ops.push(-(v - 251) * 256 - d[i + 1] - 108); i += 2; }
  }
  return out;
}

/** @param {Uint8Array} b */
export function cffLayout(b) {
  const names = index(b, b[2]), tops = index(b, names.end), strings = index(b, tops.end), gsubrs = index(b, strings.end);
  const top = dict(tops.items[0].bytes);
  const get = (d, op) => d.find(([o]) => o === op)?.[1];
  const charStrings = index(b, get(top, 17)[0]).items.map((x) => x.bytes);
  const fdArrayAt = get(top, 1236)?.[0];
  const fontDicts = fdArrayAt == null ? [] : index(b, fdArrayAt).items.map((x) => dict(x.bytes));
  return { top, strings: strings.items.length, gsubrs: gsubrs.items.length, charStrings, fdArrayAt, fdSelectAt: get(top, 1237)?.[0], fontDicts, get };
}

/** @param {Uint8Array} b @param {number} at @param {number} nGlyphs @param {number} fdCount */
function fdSelectFault(b, at, nGlyphs, fdCount) {
  if (b[at] === 0) {
    for (let g = 0; g < nGlyphs; g++) if (b[at + 1 + g] >= fdCount) return `glyph ${g} names Font DICT ${b[at + 1 + g]}`;
    return null;
  }
  if (b[at] !== 3) return `format ${b[at]}`;
  const n = (b[at + 1] << 8) | b[at + 2];
  if (!n) return 'no ranges';
  let prev = -1;
  for (let r = 0; r < n; r++) {
    const p = at + 3 + r * 3, first = (b[p] << 8) | b[p + 1];
    if (r === 0 ? first !== 0 : first <= prev) return `range ${r} starts at glyph ${first}`;
    if (b[p + 2] >= fdCount) return `range ${r} names Font DICT ${b[p + 2]}`;
    prev = first;
  }
  const sentinel = (b[at + 3 + n * 3] << 8) | b[at + 4 + n * 3];
  return sentinel === nGlyphs ? null : `sentinel ${sentinel}, glyphs ${nGlyphs}`;
}

/** The charstring faults of one glyph: hint order, stem operand parity, stem count, stack depth. @param {Uint8Array} cs */
function charStringFaults(cs) {
  const out = [];
  let stack = 0, stems = 0, widthSeen = false, moved = false, sawV = false, ended = false;
  for (let i = 0; i < cs.length;) {
    const x = cs[i];
    if (x === 28) { stack++; i += 3; } else if (x === 255) { stack++; i += 5; } else if (x >= 32) { stack++; i += x <= 246 ? 1 : 2; }
    else {
      const op = x === 12 ? 1200 + cs[i + 1] : x;
      i += x === 12 ? 2 : 1;
      if (stack > 48) out.push(`stack-depth: ${stack} arguments`);
      if (op === 1 || op === 18 || op === 3 || op === 23) {
        const vertical = op === 3 || op === 23;
        if (moved) out.push('hint-order: a stem after the first moveto');
        if (!vertical && sawV) out.push('hint-order: hstem after vstem');
        if (vertical) sawV = true;
        const args = stack % 2 && !widthSeen ? stack - 1 : stack;
        if (args % 2) out.push(`stem-parity: ${stack} operands`);
        stems += args / 2;
        widthSeen = true;
      } else if (op === 19 || op === 20) { widthSeen = true; i += (stems + 7) >> 3; }
      else if (op === 21 || op === 22 || op === 4) { moved = true; widthSeen = true; }
      else if (op === 14) { ended = true; break; }
      stack = 0;
    }
  }
  if (stems > 96) out.push(`stem-count: ${stems} stems`);
  if (!ended) out.push('endchar: the charstring does not end with endchar');
  return out;
}

/** @param {Uint8Array} b @param {{ hinted?: boolean }} [options] */
export function cffLint(b, { hinted = false } = {}) {
  const out = [];
  const L = cffLayout(b), { top, get } = L;
  const ros = get(top, 1230);
  const cid = !!ros;
  if (cid) {
    if (ros.length !== 3) out.push(`ros-operands: ${ros.length}`);
    if (top[0][0] !== 1230) out.push('ros-first: ROS is not the Top DICT\'s first entry');
    if (ros.slice(0, 2).some((sid) => !(sid < STRINGS_STANDARD + L.strings))) out.push('ros-strings: a registry or ordering string id past the String INDEX');
    if (get(top, 18)) out.push('cid-top-private: a CIDFont with a Private DICT in its Top DICT');
    const fault = L.fdSelectAt == null ? 'no FDSelect' : fdSelectFault(b, L.fdSelectAt, L.charStrings.length, L.fontDicts.length);
    if (fault) out.push(`fdselect: ${fault}`);
  }
  const privs = cid ? L.fontDicts.map((fd) => get(fd, 18)) : [get(top, 18)];
  for (const p of privs) {
    if (!p || p.length !== 2) { out.push(`private-operands: ${p?.length ?? 0}`); continue; }
    const [size, at] = p;
    if (!(size >= 0 && at >= 0 && at + size <= b.length)) { out.push(`private-inside: ${size} bytes at ${at}, table ${b.length}`); continue; }
    if (hinted && size === 0) out.push('private-empty: a hinted font with an empty Private DICT');
    if (at + size !== b.length) out.push(`private-placed: the Private ends at ${at + size}, the table at ${b.length}`);
    const priv = dict(b.subarray(at, at + size));
    for (const [op, operands] of priv) {
      if ([10, 11, 1209, 1210, 1211].includes(op) && operands.length !== 1) out.push(`one-operand: operator ${op} has ${operands.length}`);
      if ((op === 1212 || op === 1213) && !operands.length) out.push(`stemsnap-empty: operator ${op}`);
      if ((op === 1212 || op === 1213) && operands.length > 12) out.push(`stemsnap-max: operator ${op} has ${operands.length}`);
      if ((op === 6 || op === 7) && operands.length % 2) out.push(`blues-even: operator ${op} has ${operands.length}`);
      if ((op === 6 || op === 7) && operands.slice(1).some((d) => d < 0)) out.push(`blues-ascending: operator ${op}`);
    }
    const rank = (op) => (op % 1200) + (op >= 1200 ? 100 : 0);
    if (priv.some(([op], i) => i && rank(op) < rank(priv[i - 1][0]))) out.push('private-order: operators out of ascending order');
  }
  L.charStrings.forEach((cs, gid) => { for (const f of charStringFaults(cs)) out.push(`${f} (glyph ${gid})`); });
  return out;
}
