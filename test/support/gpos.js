// A small reader for the GPOS and GDEF tables the static writer emits, kept
// apart from src/export/tables.js so the tests do not read the bytes through
// the code that wrote them. Reads features, lookup types, coverage and format 1
// anchors of MarkBasePos and MarkMarkPos, then places a sequence the way a
// shaper does for marks: each mark's anchor onto the anchor of the nearest
// earlier glyph that a lookup covers, mark-to-base before mark-to-mark.

const u16 = (v, o) => v.getUint16(o), i16 = (v, o) => v.getInt16(o);

function coverage(v, o) {
  const fmt = u16(v, o), out = [];
  if (fmt === 1) for (let i = 0, n = u16(v, o + 2); i < n; i++) out.push(u16(v, o + 4 + i * 2));
  else for (let i = 0, n = u16(v, o + 2); i < n; i++) { const a = u16(v, o + 4 + i * 6), b = u16(v, o + 6 + i * 6); for (let g = a; g <= b; g++) out.push(g); }
  return out;
}
/** An anchor's [x, y]; a format 3 anchor's VariationIndex deltas are added through vary(outer, inner) when given. */
function anchor(v, o, vary) {
  let x = i16(v, o + 2), y = i16(v, o + 4);
  if (u16(v, o) === 3 && vary) {
    const dev = (off) => (off ? vary(u16(v, o + off), u16(v, o + off + 2)) : 0);
    const xo = u16(v, o + 6), yo = u16(v, o + 8);
    for (const off of [xo, yo]) if (off && u16(v, o + off + 4) !== 0x8000) throw new Error('not a VariationIndex table');
    x += dev(xo); y += dev(yo);
  }
  return [x, y];
}

/** { features: { tag: [lookup index] }, lookups: [{ type, marks: Map(gid -> [cls, x, y]), bases: Map(gid -> [[x, y] per class]) }] } */
export function readGPOS(bytes, vary = null) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fl = u16(v, 6), ll = u16(v, 8);
  const features = {};
  for (let i = 0, n = u16(v, fl); i < n; i++) {
    const tag = String.fromCharCode(...bytes.subarray(fl + 2 + i * 6, fl + 6 + i * 6));
    const f = fl + u16(v, fl + 6 + i * 6);
    features[tag] = Array.from({ length: u16(v, f + 2) }, (_, k) => u16(v, f + 4 + k * 2));
  }
  const lookups = [];
  for (let i = 0, n = u16(v, ll); i < n; i++) {
    const l = ll + u16(v, ll + 2 + i * 2);
    const type = u16(v, l);
    const look = { type, marks: new Map(), bases: new Map() };
    if (type === 4 || type === 6) {
      for (let k = 0, m = u16(v, l + 4); k < m; k++) {
        const s = l + u16(v, l + 6 + k * 2);
        const markCov = coverage(v, s + u16(v, s + 2)), baseCov = coverage(v, s + u16(v, s + 4));
        const classes = u16(v, s + 6), ma = s + u16(v, s + 8), ba = s + u16(v, s + 10);
        markCov.forEach((g, j) => look.marks.set(g, [u16(v, ma + 2 + j * 4), ...anchor(v, ma + u16(v, ma + 4 + j * 4), vary)]));
        baseCov.forEach((g, j) => look.bases.set(g, Array.from({ length: classes }, (_, c) => {
          const off = u16(v, ba + 2 + (j * classes + c) * 2);
          return off ? anchor(v, ba + off, vary) : null;
        })));
      }
    }
    lookups.push(look);
  }
  return { features, lookups };
}

/**
 * GDEF 1.3's item variation store read at a normalized location (one value per
 * axis, -1 to 1): returns (outer, inner) => the interpolated delta, rounded.
 */
export function readGDEFVariation(bytes, location) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (u16(v, 2) < 3) throw new Error('GDEF has no item variation store');
  const store = v.getUint32(14);
  const rl = store + v.getUint32(store + 2);
  const axes = u16(v, rl), nRegions = u16(v, rl + 2);
  const f2 = (o) => v.getInt16(o) / 16384;
  const scalars = Array.from({ length: nRegions }, (_, r) => {
    let s = 1;
    for (let a = 0; a < axes; a++) {
      const o = rl + 4 + (r * axes + a) * 6, [lo, peak, hi] = [f2(o), f2(o + 2), f2(o + 4)], c = location[a] ?? 0;
      if (peak === 0) continue;
      if (c < lo || c > hi) return 0;
      if (c === peak) continue;
      s *= c < peak ? (c - lo) / (peak - lo) : (hi - c) / (hi - peak);
    }
    return s;
  });
  return (outer, inner) => {
    const d = store + v.getUint32(store + 8 + outer * 4);
    const words = u16(v, d + 2) & 0x7fff, n = u16(v, d + 4);
    const regionOf = Array.from({ length: n }, (_, k) => u16(v, d + 6 + k * 2));
    let o = d + 6 + n * 2 + inner * (words * 2 + (n - words));
    let sum = 0;
    for (let k = 0; k < n; k++) {
      const delta = k < words ? v.getInt16(o) : v.getInt8(o);
      o += k < words ? 2 : 1;
      sum += delta * scalars[regionOf[k]];
    }
    return Math.round(sum);
  };
}

/** GDEF glyph classes: Map(gid -> class), from a format 1 or 2 ClassDef. */
export function readGDEFClasses(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const o = u16(v, 4), out = new Map();
  if (!o) return out;
  if (u16(v, o) === 2) for (let i = 0, n = u16(v, o + 2); i < n; i++) { const a = u16(v, o + 4 + i * 6), b = u16(v, o + 6 + i * 6), c = u16(v, o + 8 + i * 6); for (let g = a; g <= b; g++) out.set(g, c); }
  else for (let i = 0, start = u16(v, o + 2), n = u16(v, o + 4); i < n; i++) { const c = u16(v, o + 6 + i * 2); if (c) out.set(start + i, c); }
  return out;
}

/**
 * Origins of each glyph of a sequence: { gid, x, y } with marks attached.
 * advances: Map(gid -> advance). features: which features to apply.
 */
export function placeMarks(gpos, classes, gids, advances, features = ['mark', 'mkmk']) {
  let pen = 0;
  const out = gids.map((g) => { const p = { gid: g, x: pen, y: 0 }; pen += advances.get(g); return p; });
  const isMark = (g) => classes.get(g) === 3;
  for (const tag of features) {
    for (const li of gpos.features[tag] ?? []) {
      const l = gpos.lookups[li];
      for (let i = 1; i < out.length; i++) {
        const m = l.marks.get(out[i].gid);
        if (!m) continue;
        // mark-to-base: the nearest earlier glyph that is not a mark; mark-to-mark: the glyph just before.
        let j = i - 1;
        if (l.type === 4) while (j >= 0 && isMark(out[j].gid)) j--;
        else if (!isMark(out[j].gid)) continue;
        if (j < 0) continue;
        const b = l.bases.get(out[j].gid)?.[m[0]];
        if (!b) continue;
        out[i].x = out[j].x + b[0] - m[1];
        out[i].y = out[j].y + b[1] - m[2];
      }
    }
  }
  return out;
}

/**
 * Kerning from the kern lookups (PairPos format 1, through Extension lookups
 * too): Map("gid1 gid2" -> x advance), with XAdvDevice VariationIndex deltas
 * added through vary(outer, inner) when given. Device offsets count from the
 * PairSet, as fontTools reads them.
 */
export function readKernPairs(bytes, vary = null) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ll = u16(v, 8), out = new Map();
  for (let i = 0, n = u16(v, ll); i < n; i++) {
    const l = ll + u16(v, ll + 2 + i * 2);
    for (let k = 0, m = u16(v, l + 4); k < m; k++) {
      let s = l + u16(v, l + 6 + k * 2), type = u16(v, l);
      if (type === 9) { type = u16(v, s + 2); s += v.getUint32(s + 4); }
      if (type !== 2 || u16(v, s) !== 1) continue;
      const vf1 = u16(v, s + 4), firsts = coverage(v, s + u16(v, s + 2));
      const size = 2 + (vf1 & 0x0004 ? 2 : 0) + (vf1 & 0x0040 ? 2 : 0);
      firsts.forEach((g1, j) => {
        const ps = s + u16(v, s + 10 + j * 2);
        for (let r = 0, c = u16(v, ps); r < c; r++) {
          const at = ps + 2 + r * size;
          let x = i16(v, at + 2);
          const dev = vf1 & 0x0040 ? u16(v, at + 4) : 0;
          if (dev && vary) x += vary(u16(v, ps + dev), u16(v, ps + dev + 2));
          out.set(`${g1} ${u16(v, at)}`, x);
        }
      });
    }
  }
  return out;
}
