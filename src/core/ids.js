// Stable ids for glyphs, and the lookups between a glyph's id and its name.
//
// A glyph's name is a label: renameGlyph changes it. Its id (a ULID, saved in
// the glyph's UFO lib as com.stemma.glyphId) never changes, so anything that
// holds on to a glyph across edits (a result set, a proposal) holds the id and
// asks for the current name when it prints. Masters already have ids
// (font.masters[].id); their names are labels too.
//
//   ulid()                    a new id
//   ensureGlyphIds(font)      give every glyph an id; mutates the glyph records, returns how many
//   glyphIdOf(font, name)     the id of the glyph called name, or null
//   glyphNameOf(font, id)     the current name of the glyph with that id, or null

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID: 48 bits of milliseconds and 80 random bits, in Crockford base 32. */
export function ulid(now = Date.now()) {
  let t = '';
  for (let i = 0, ms = now; i < 10; i++) { t = CROCKFORD[ms % 32] + t; ms = Math.floor(ms / 32); }
  const rnd = new Uint8Array(16);
  globalThis.crypto.getRandomValues(rnd);
  let r = '';
  for (let i = 0; i < 16; i++) r += CROCKFORD[rnd[i] % 32];
  return t + r;
}

/**
 * Give every glyph a stable id. The id is set on the glyph record in place, so
 * the record keeps its identity: undo entries and proposals that hold the same
 * record see the id too. Returns the number of ids assigned.
 */
export function ensureGlyphIds(font) {
  let n = 0;
  for (const g of Object.values(font.glyphs)) if (!g.id) { g.id = ulid(); n++; }
  return n;
}

// id -> name, per glyphs map. A font revision makes a new glyphs map, so the cache never goes stale.
const byId = new WeakMap();

function index(font) {
  let m = byId.get(font.glyphs);
  if (!m) {
    m = new Map();
    for (const [name, g] of Object.entries(font.glyphs)) if (g.id) m.set(g.id, name);
    byId.set(font.glyphs, m);
  }
  return m;
}

/** The id of the glyph called name, or null. */
export function glyphIdOf(font, name) {
  return font.glyphs[name]?.id ?? null;
}

/** The current name of the glyph with this id, or null when no glyph has it. */
export function glyphNameOf(font, id) {
  return index(font).get(id) ?? null;
}
