// A Type 2 reader for the tests, written from Adobe TN 5176 (CFF) and TN 5177 (Type 2 charstrings) and not from
// src/export/cff.js, so the autohinter's output is read by code that does not share its mistakes (test/export.test.js,
// and the CID-keyed font of test/manyGlyphs.test.js through test/fixtures/manyCffChild.mjs).
import { readSfnt } from '../../src/export/sfnt.js';
import * as opentype from '../../src/vendor/opentype/opentype.min.mjs';

/**
 * The stem hints of every glyph of an OTF, read by a Type 2 reader written here from TN 5176 and
 * 5177 (not src/export/cff.js): { name: { h: [[lo, hi]], v: [[lo, hi]], ops: [operator] } } with
 * ghosts as their edge pairs, and the Private DICT's raw operands by operator. A CIDFont's Private
 * is its one Font DICT's (FDArray, then the Font DICT's Private [size, offset]). `byGid` holds the
 * same records by glyph id; `privAt`, `privSize` and `charStrings` are the table's own bytes as read
 * here. With `names: false`, opentype.js is not asked for glyph names and `glyphs` stays empty.
 * @param {Uint8Array} bytes @param {{ names?: boolean }} [options]
 */
export function hintsOf(bytes, { names: withNames = true } = {}) {
  const b = readSfnt(bytes).tables.get('CFF ');
  const index = (at) => {
    const n = (b[at] << 8) | b[at + 1];
    if (!n) return { items: [], end: at + 2 };
    const os = b[at + 2], off = (i) => { let v = 0; for (let k = 0; k < os; k++) v = v * 256 + b[at + 3 + i * os + k]; return v; };
    const base = at + 2 + (n + 1) * os;
    return { items: Array.from({ length: n }, (_, i) => b.slice(base + off(i), base + off(i + 1))), end: base + off(n) };
  };
  const dict = (d) => {
    const out = {}; let ops = [];
    for (let i = 0; i < d.length;) {
      const v = d[i];
      if (v <= 21) { const op = v === 12 ? 1200 + d[++i] : v; i++; out[op] = ops; ops = []; }
      else if (v === 28) { ops.push((d[i + 1] << 24 >> 16) | d[i + 2]); i += 3; }
      else if (v === 29) { ops.push((d[i + 1] << 24) | (d[i + 2] << 16) | (d[i + 3] << 8) | d[i + 4]); i += 5; }
      else if (v === 30) { while ((d[i] & 15) !== 15 && (d[i] >> 4) !== 15) i++; i++; ops.push('real'); }
      else if (v <= 246) { ops.push(v - 139); i++; }
      else if (v <= 250) { ops.push((v - 247) * 256 + d[i + 1] + 108); i += 2; }
      else { ops.push(-(v - 251) * 256 - d[i + 1] - 108); i += 2; }
    }
    return out;
  };
  const names = index(b[2]), top = index(names.end), strings = index(top.end);
  const td = dict(top.items[0]);
  const charStrings = index(td[17][0]).items;
  // A CIDFont (ROS, 1230) keeps its Private in the Font DICT the FDArray (1236) holds; Stemma writes one.
  const fd = td[1236] ? dict(index(td[1236][0]).items[0]) : null;
  const [privSize, privAt] = (fd ?? td)[18] ?? [0, 0];
  const priv = dict(b.slice(privAt, privAt + privSize));
  const f = withNames ? opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) : null;
  void strings;
  const glyphs = {}, byGid = [];
  charStrings.forEach((cs, gid) => {
    const stack = [], ops = [], h = [], v = [], hb = [], vb = [], prog = [];
    const NAMES = { 1: 'hstem', 3: 'vstem', 21: 'rmoveto', 22: 'hmoveto', 4: 'vmoveto', 14: 'endchar' };
    for (let i = 0; i < cs.length;) {
      const x = cs[i];
      if (x === 28) { stack.push((cs[i + 1] << 24 >> 16) | cs[i + 2]); i += 3; continue; }
      if (x >= 32) { if (x <= 246) { stack.push(x - 139); i++; } else if (x <= 250) { stack.push((x - 247) * 256 + cs[i + 1] + 108); i += 2; } else if (x <= 254) { stack.push(-(x - 251) * 256 - cs[i + 1] - 108); i += 2; } else { i += 5; stack.push(0); } continue; }
      const op = x === 12 ? 1200 + cs[i + 1] : x;
      i += x === 12 ? 2 : 1;
      ops.push(op);
      prog.push(...stack, NAMES[op] ?? op);
      if (op === 1 || op === 3) {
        const args = stack.length % 2 ? stack.slice(1) : stack;
        let end = 0;
        for (let k = 0; k < args.length; k += 2) {
          const pos = end + args[k], w = args[k + 1];
          (op === 1 ? h : v).push(w === -21 ? [pos + w, pos + w] : w === -20 ? [pos, pos] : [pos, pos + w]);
          // The band each stem takes as encoded: a ghost's 20 or 21 units too, so overlap checks see it.
          (op === 1 ? hb : vb).push([Math.min(pos, pos + w), Math.max(pos, pos + w)]);
          end = pos + w;
        }
      }
      stack.length = 0;
      if (op === 21 || op === 22 || op === 4) { ops.push('...'); break; }
    }
    byGid.push({ h, v, hb, vb, ops, prog });
    if (f) glyphs[f.glyphs.get(gid).name] = byGid[gid];
  });
  return { glyphs, byGid, priv, privAt, privSize, cid: !!td[1230], table: b, charStrings };
}
