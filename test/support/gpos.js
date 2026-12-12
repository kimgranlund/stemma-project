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
const anchor = (v, o) => [i16(v, o + 2), i16(v, o + 4)];

/** { features: { tag: [lookup index] }, lookups: [{ type, marks: Map(gid -> [cls, x, y]), bases: Map(gid -> [[x, y] per class]) }] } */
export function readGPOS(bytes) {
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
        markCov.forEach((g, j) => look.marks.set(g, [u16(v, ma + 2 + j * 4), ...anchor(v, ma + u16(v, ma + 4 + j * 4))]));
        baseCov.forEach((g, j) => look.bases.set(g, Array.from({ length: classes }, (_, c) => {
          const off = u16(v, ba + 2 + (j * classes + c) * 2);
          return off ? anchor(v, ba + off) : null;
        })));
      }
    }
    lookups.push(look);
  }
  return { features, lookups };
}

/** GDEF glyph classes: Map(gid -> class), from a format 1 or 2 ClassDef. */
export function readGDEFClasses(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const o = u16(v, 4), out = new Map();
  if (!o) return out;
  if (u16(v, o) === 2) for (let i = 0, n = u16(v, o + 2); i < n; i++) { const a = u16(v, o + 4 + i * 6), b = u16(v, o + 6 + i * 6), c = u16(v, o + 8 + i * 6); for (let g = a; g <= b; g++) out.set(g, c); }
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
