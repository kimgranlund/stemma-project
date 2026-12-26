// Stable ids for glyphs, and the lookups between a glyph's id and its name.
//
// A glyph's name is a label: renameGlyph changes it. Its id (a ULID, saved in
// the glyph's UFO lib as com.stemma.glyphId) never changes, so anything that
// holds on to a glyph across edits (a result set, a proposal) holds the id and
// asks for the current name when it prints. Masters already have ids
// (font.masters[].id); their names are labels too.
//
//   ulid()                    a new id
//   ulidRun(first)            a mint of ids that count up from first, the same on every side that runs it
//   ensureGlyphIds(font, mint) give every glyph an id; mutates the glyph records, returns how many.
//                             mint(name) makes each id (default ulid()); a session passes one that
//                             reuses the ids a replayed script recorded (src/agent/script.js)
//   glyphIdOf(font, name)     the id of the glyph called name, or null
//   glyphNameOf(font, id)     the current name of the glyph with that id, or null
/** @import { Font } from './types.js' */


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
 * A mint of ids that follow one another from `first`, a ULID: first itself, then its random part
 * counted up by one each time, as the ULID spec makes ids monotonic within one millisecond
 * (https://github.com/ulid/spec, "Monotonicity", read 17 December 2026). The page and the store
 * worker read one compiled font each (src/store/client.js); the page mints `first` and both run this
 * mint over the same glyphs in the same order, so both give every glyph the same id.
 * @param {string} first @returns {() => string}
 */
export function ulidRun(first) {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(first)) throw new Error(`ulidRun: ${first} is not a ULID (26 characters of Crockford base 32, such as ${ulid(0)})`);
  const digits = [...first].map((c) => CROCKFORD.indexOf(c));
  let started = false;
  return () => {
    if (started) {
      // Count up from the last character; a carry past the random part runs into the time part.
      for (let i = digits.length - 1; i >= 0; i--) { if (++digits[i] < 32) break; digits[i] = 0; }
    }
    started = true;
    let out = '';
    for (const d of digits) out += CROCKFORD[d];
    return out;
  };
}

/**
 * Give every glyph a stable id. The id is set on the glyph record in place, so
 * the record keeps its identity: undo entries and proposals that hold the same
 * record see the id too. Returns the number of ids assigned.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {(name: string) => string} [mint] makes the id for the glyph called name
 */
export function ensureGlyphIds(font, mint = () => ulid()) {
  let n = 0;
  for (const [name, g] of Object.entries(font.glyphs)) if (!g.id) { g.id = mint(name); n++; }
  return n;
}

// id -> name, per glyphs map. A font revision makes a new glyphs map, so the cache never goes stale.
/** @type {WeakMap<Font['glyphs'], Map<string, string>>} */
const byId = new WeakMap();

/** @param {{ glyphs: Font['glyphs'] }} font */
function index(font) {
  let m = byId.get(font.glyphs);
  if (!m) {
    m = new Map();
    for (const [name, g] of Object.entries(font.glyphs)) if (g?.id) m.set(g.id, name);
    byId.set(font.glyphs, m);
  }
  return m;
}

/**
 * The id of the glyph called name, or null.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string} name
 * @returns {string | null}
 */
export function glyphIdOf(font, name) {
  return (Object.hasOwn(font.glyphs, name) ? font.glyphs[name].id : null) ?? null;
}

/**
 * The current name of the glyph with this id, or null when no glyph has it.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string | null | undefined} id
 * @param {string} [likely] the name it probably has: where it does, the list of glyphs is not walked for its index
 * @returns {string | null}
 */
export function glyphNameOf(font, id, likely) {
  if (id == null) return null;
  if (likely != null && Object.hasOwn(font.glyphs, likely) && font.glyphs[likely]?.id === id) return likely;
  return index(font).get(id) ?? null;
}
