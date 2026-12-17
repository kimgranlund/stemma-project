// The OpenType feature file (features.fea) as a syntax tree: a lexer that follows
// include() and a parser for the statements feaLib compiles into GSUB, GPOS and GDEF. Syntax only:
// the caller reads included files, and src/export/feaBuild.js compiles the tree.
//
//   parseFea(text, { glyphs: Set(names), file: 'features.fea', include: (path, from) => text | null })
//     -> { statements, markClasses: Map(name -> [{ glyphs, anchor, loc }]) }
//
// Glyph classes come out resolved: { glyphs: [names in order], single: true for a bare glyph name }.
// Named anchors and value records are resolved too, so the builder (src/export/feaBuild.js) sees plain data.
// A variable value in an anchor or value record is { type: 'scalar', values: [{ location, value }], loc },
// and `conditionset` and `variation` blocks are statements of their own (feaLib 4.69.1 syntax).
// Syntax: the OpenType Feature File Specification, document version 1.27 (adobe-type-tools/afdko,
// docs/OpenTypeFeatureFileSpecification.md, read 12 December 2026); where the spec leaves a choice
// open, fontTools feaLib 4.69.1 (feaLib/lexer.py and parser.py) decides, since fontmake uses it.

export class FeaError extends Error {
  constructor(message, loc) {
    super(loc ? `${loc.file} line ${loc.line}: ${message}` : message);
    this.loc = loc;
  }
}

const NAME_START = /[A-Za-z_+*:.^~!\\]/;
const NAME_CONT = /[A-Za-z0-9_.+*:^~!/-]/;
const SYMBOLS = new Set([';', ',', "'", '{', '}', '[', ']', '<', '>', '(', ')', '=', '-']);
const MAX_INCLUDE_DEPTH = 50;

/** Tokens of one file, includes expanded in place: { t: name|class|num|float|str|sym|comment, v, loc }. */
function lex(text, file, include, depth = 0) {
  const out = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0, line = 1; // a UTF-8 byte order mark, as feaLib skips it
  const n = text.length;
  const loc = () => ({ file, line });
  while (i < n) {
    const c = text[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '#') {
      let j = i;
      while (j < n && text[j] !== '\n' && text[j] !== '\r') j++;
      out.push({ t: 'comment', v: text.slice(i, j), loc: loc() });
      i = j;
      continue;
    }
    if (c === '"') {
      const start = loc();
      let j = i + 1;
      while (j < n && text[j] !== '"') { if (text[j] === '\n') line++; j++; }
      if (j >= n) throw new FeaError('Expected the closing quote of a string', start);
      out.push({ t: 'str', v: text.slice(i + 1, j).replace(/\r?\n\s*/g, ''), loc: start });
      i = j + 1;
      continue;
    }
    if (c === '@') {
      let j = i + 1;
      while (j < n && NAME_CONT.test(text[j])) j++;
      if (j === i + 1) throw new FeaError('Expected a glyph class name after @', loc());
      out.push({ t: 'class', v: text.slice(i + 1, j), loc: loc() });
      i = j;
      continue;
    }
    if (c === '\\' && /[0-9]/.test(text[i + 1] ?? '')) {
      let j = i + 1;
      while (j < n && /[0-9]/.test(text[j])) j++;
      out.push({ t: 'cid', v: Number(text.slice(i + 1, j)), loc: loc() });
      i = j;
      continue;
    }
    const neg = c === '-' && /[0-9]/.test(text[i + 1] ?? '');
    if (/[0-9]/.test(c) || neg) {
      let j = i + (neg ? 1 : 0);
      if (text[j] === '0' && (text[j + 1] === 'x' || text[j + 1] === 'X')) {
        j += 2;
        while (j < n && /[0-9a-fA-F]/.test(text[j])) j++;
        out.push({ t: 'num', v: parseInt(text.slice(i, j).replace('-', ''), 16) * (neg ? -1 : 1), hex: true, loc: loc() });
        i = j;
        continue;
      }
      while (j < n && /[0-9]/.test(text[j])) j++;
      if (text[j] === '.' && /[0-9]/.test(text[j + 1] ?? '')) {
        j++;
        while (j < n && /[0-9]/.test(text[j])) j++;
        out.push({ t: 'float', v: Number(text.slice(i, j)), loc: loc() });
      } else {
        out.push({ t: 'num', v: Number(text.slice(i, j)), loc: loc() });
      }
      i = j;
      continue;
    }
    if (NAME_START.test(c)) {
      let j = i + 1;
      while (j < n && NAME_CONT.test(text[j])) j++;
      const raw = text.slice(i, j);
      const at = loc();
      i = j;
      if (raw === 'include') {
        // include(path): the path is everything up to the closing parenthesis.
        while (i < n && /\s/.test(text[i])) { if (text[i] === '\n') line++; i++; }
        if (text[i] !== '(') throw new FeaError('Expected ( after include', at);
        const close = text.indexOf(')', i);
        if (close < 0) throw new FeaError('Expected ) to close include(', at);
        const path = text.slice(i + 1, close).trim();
        i = close + 1;
        while (i < n && /[ \t]/.test(text[i])) i++;
        if (text[i] === ';') i++;
        if (depth >= MAX_INCLUDE_DEPTH) throw new FeaError(`Too many nested includes (more than ${MAX_INCLUDE_DEPTH})`, at);
        const body = include ? include(path, file) : null;
        if (body == null) throw new FeaError(`The included file ${path} was not found`, at);
        // A loop, not a spread: one argument per token overflows a small stack for a large included file (issue #481).
        /** @type {any[]} */
        const inner = lex(body.text, body.file, include, depth + 1);
        for (const tok of inner) out.push(tok);
        continue;
      }
      out.push({ t: 'name', v: raw.startsWith('\\') ? raw.slice(1) : raw, escaped: raw.startsWith('\\'), loc: at });
      continue;
    }
    if (SYMBOLS.has(c)) { out.push({ t: 'sym', v: c, loc: loc() }); i++; continue; }
    throw new FeaError(`Unexpected character ${JSON.stringify(c)}`, loc());
  }
  return out;
}

const AUTOMATIC = /^#\s*Automatic Code/;
const VERTICAL = new Set(['vkrn', 'vpal', 'vhal', 'valt']);
const UNSUPPORTED_TABLES = new Set(['BASE', 'OS/2', 'head', 'hhea', 'vhea', 'vmtx', 'STAT']);

/** Glyph name ranges, as feaLib's make_glyph_range_: a-z, A.sc-Z.sc, a01-a20. */
function glyphRange(start, limit, loc) {
  if (start.length !== limit.length) throw new FeaError(`Bad range: ${start} and ${limit} must have the same length`, loc);
  let p = 0;
  while (p < start.length && start[p] === limit[p]) p++;
  let s = 0;
  while (s < start.length - p && start[start.length - 1 - s] === limit[limit.length - 1 - s]) s++;
  const prefix = start.slice(0, p), suffix = s ? start.slice(start.length - s) : '';
  const a = start.slice(p, start.length - s), b = limit.slice(p, limit.length - s);
  if (a >= b) throw new FeaError(`Start of range ${start}-${limit} must be smaller than its end`, loc);
  const out = [];
  if ((/^[A-Z]$/.test(a) && /^[A-Z]$/.test(b)) || (/^[a-z]$/.test(a) && /^[a-z]$/.test(b))) {
    for (let k = a.charCodeAt(0); k <= b.charCodeAt(0); k++) out.push(prefix + String.fromCharCode(k) + suffix);
  } else if (/^[0-9]{1,3}$/.test(a) && /^[0-9]{1,3}$/.test(b)) {
    for (let k = Number(a); k <= Number(b); k++) out.push(prefix + String(k).padStart(a.length, '0') + suffix);
  } else {
    throw new FeaError(`Bad range: ${start}-${limit}`, loc);
  }
  return out;
}

class Parser {
  constructor(tokens, glyphs) {
    this.all = tokens;
    this.toks = tokens.filter((t) => t.t !== 'comment' || AUTOMATIC.test(t.v));
    this.i = 0;
    this.glyphs = glyphs;
    this.scopes = [{ classes: new Map(), anchors: new Map(), values: new Map() }];
    this.lookups = new Set();
    this.markClasses = new Map();
    this.vertical = false;
  }

  get tok() { return this.toks[this.i]; }
  get loc() { return (this.toks[this.i] ?? this.toks[this.i - 1])?.loc ?? { file: 'features.fea', line: 1 }; }
  peek(k = 0) { return this.toks[this.i + k]; }
  next() { const t = this.toks[this.i++]; if (!t) throw new FeaError('Unexpected end of file', this.toks.at(-1)?.loc); return t; }
  isSym(v, k = 0) { const t = this.peek(k); return t?.t === 'sym' && t.v === v; }
  isName(v, k = 0) { const t = this.peek(k); return t?.t === 'name' && !t.escaped && (v === undefined || (Array.isArray(v) ? v.includes(t.v) : t.v === v)); }
  sym(v) { const t = this.next(); if (t.t !== 'sym' || t.v !== v) throw new FeaError(`Expected "${v}"`, t.loc); return t; }
  name() { const t = this.next(); if (t.t !== 'name') throw new FeaError('Expected a name', t.loc); return t.v; }
  keyword(v) { const t = this.next(); if (t.t !== 'name' || t.v !== v) throw new FeaError(`Expected "${v}"`, t.loc); return t; }
  number() {
    const t = this.next();
    if (t.t === 'sym' && t.v === '(') throw new FeaError('A variable value (axis=value:number) is allowed only in an anchor or a value record', t.loc);
    if (t.t !== 'num') throw new FeaError('Expected a number', t.loc);
    return t.v;
  }
  /** A number, or a variable scalar `(wght=200:10 wght=900,wdth=75:20)` in an anchor or value record. */
  coordinate() {
    return this.isSym('(') ? this.scalar() : this.number();
  }
  /**
   * A variable scalar, as feaLib 4.69.1 expect_variable_scalar_ and expect_master_ read it: each master is
   * axis=value pairs (user coordinates) joined by commas, then :number, which lexes as a name (":10"); a
   * bare number is the default location's value.
   */
  scalar() {
    const loc = this.sym('(').loc;
    const values = [];
    let sawDefault = false;
    while (!this.isSym(')')) {
      const t = this.next();
      if (t.t === 'num') {
        if (sawDefault) throw new FeaError('Duplicate value for the default location', t.loc);
        sawDefault = true;
        values.push({ location: {}, value: t.v });
        continue;
      }
      /** @type {Record<string, number>} */
      const location = {};
      let cur = t;
      for (;;) {
        if (cur.t !== 'name') throw new FeaError('Expected an axis name', cur.loc);
        const axis = cur.v;
        this.sym('=');
        const v = this.next();
        if (v.t !== 'num' && v.t !== 'float') throw new FeaError('Expected a number after =', v.loc);
        if (Object.prototype.hasOwnProperty.call(location, axis)) throw new FeaError(`Axis ${axis} is named twice in one location`, v.loc);
        location[axis] = v.v;
        const after = this.peek();
        if (after?.t === 'name' && after.v.startsWith(':')) break;
        this.sym(',');
        cur = this.next();
      }
      const valueTok = this.next();
      const value = Number(valueTok.v.slice(1));
      if (!Number.isInteger(value)) throw new FeaError(`Expected a whole number after :, not "${valueTok.v.slice(1)}"`, valueTok.loc);
      values.push({ location, value });
    }
    this.sym(')');
    if (!values.length) throw new FeaError('An empty variable value', loc);
    return { type: 'scalar', values, loc };
  }
  /** A size in decipoints: an integer is decipoints already, a decimal number is points (feaLib's expect_decipoint_). */
  decipoints() {
    const t = this.next();
    if (t.t !== 'num' && t.t !== 'float') throw new FeaError('Expected a number', t.loc);
    return t.t === 'float' ? Math.round(t.v * 10) : t.v;
  }
  string() { const t = this.next(); if (t.t !== 'str') throw new FeaError('Expected a string', t.loc); return t.v; }
  tag() {
    const t = this.next();
    if (t.t !== 'name' && t.t !== 'num') throw new FeaError('Expected a tag', t.loc);
    const v = String(t.v);
    if (v.length > 4) throw new FeaError(`Tags cannot be longer than 4 characters: ${v}`, t.loc);
    return v.padEnd(4, ' ');
  }
  semi() { this.sym(';'); }

  enter() { this.scopes.push({ classes: new Map(), anchors: new Map(), values: new Map() }); }
  leave() { this.scopes.pop(); }
  resolve(kind, name) {
    for (let k = this.scopes.length - 1; k >= 0; k--) if (this.scopes[k][kind].has(name)) return this.scopes[k][kind].get(name);
    return undefined;
  }

  parse() {
    const statements = [];
    while (this.i < this.toks.length) {
      const t = this.tok;
      if (t.t === 'comment') { this.i++; continue; }
      if (t.t === 'sym' && t.v === ';') { this.i++; continue; }
      if (t.t === 'class') { statements.push(this.classDef()); continue; }
      if (t.t !== 'name') throw new FeaError('Expected a feature, lookup, table, languagesystem or glyph class definition', t.loc);
      switch (t.v) {
        case 'languagesystem': statements.push(this.languagesystem()); break;
        case 'feature': statements.push(this.feature()); break;
        case 'lookup': statements.push(this.lookupBlockOrRef(null)); break;
        case 'table': { const s = this.table(); if (s) statements.push(s); break; }
        case 'markClass': statements.push(this.markClass()); break;
        case 'anchorDef': this.anchorDef(); break;
        case 'valueRecordDef': this.valueRecordDef(); break;
        case 'conditionset': statements.push(this.conditionset()); break;
        case 'variation': statements.push(this.feature(true)); break;
        case 'anonymous': case 'anon':
          throw new FeaError('Anonymous data blocks are not compiled', t.loc);
        default: throw new FeaError(`Expected a feature, lookup, table, languagesystem or glyph class definition, not "${t.v}"`, t.loc);
      }
    }
    return { statements, markClasses: this.markClasses };
  }

  languagesystem() {
    const loc = this.keyword('languagesystem').loc;
    const script = this.tag(), lang = this.tag();
    this.semi();
    return { type: 'languagesystem', script, lang, loc };
  }

  classDef() {
    const t = this.next();
    this.sym('=');
    const gc = this.glyphClass({ glyphName: false });
    this.semi();
    // Glyph classes are global, wherever they are defined: feaLib keeps them out of its block scopes
    // (fontTools 4.69.1 feaLib/parser.py, glyphclasses_ is not in symbol_tables_, read 12 December 2026).
    this.scopes[0].classes.set(t.v, gc.glyphs);
    return { type: 'classDef', name: t.v, loc: t.loc };
  }

  markClass() {
    const loc = this.keyword('markClass').loc;
    const gc = this.glyphClass({ glyphName: true });
    const anchor = this.anchor();
    const ct = this.next();
    if (ct.t !== 'class') throw new FeaError('Expected a mark class name (@NAME)', ct.loc);
    this.semi();
    if (!anchor) throw new FeaError('A mark class needs an anchor, not NULL', loc);
    if (this.resolve('classes', ct.v)) throw new FeaError(`@${ct.v} is a glyph class, not a mark class`, ct.loc);
    if (!this.markClasses.has(ct.v)) this.markClasses.set(ct.v, []);
    const defs = this.markClasses.get(ct.v);
    for (const g of gc.glyphs) {
      for (const d of defs) if (d.glyphs.includes(g)) throw new FeaError(`Glyph ${g} cannot be in both @${ct.v} and @${ct.v} (already in it at line ${d.loc.line})`, loc);
    }
    defs.push({ glyphs: gc.glyphs, anchor, loc });
    return { type: 'markClass', name: ct.v, glyphs: gc.glyphs, loc };
  }

  anchorDef() {
    const loc = this.keyword('anchorDef').loc;
    const x = this.number(), y = this.number();
    let point = null;
    if (this.isName('contourpoint')) { this.i++; point = this.number(); }
    const name = this.name();
    this.semi();
    this.scopes.at(-1).anchors.set(name, { x, y, point, loc });
  }

  valueRecordDef() {
    this.keyword('valueRecordDef');
    const v = this.valueRecord(false);
    const name = this.name();
    this.semi();
    this.scopes.at(-1).values.set(name, v);
  }

  /** A glyph class: [a b c-d @X], @X, a glyph name, or (accepting null) NULL. */
  glyphClass({ glyphName = true, allowNull = false } = {}) {
    const t = this.next();
    if (t.t === 'name') {
      if (allowNull && t.v === 'NULL' && !t.escaped) return { glyphs: [], single: false, null: true };
      if (!glyphName) throw new FeaError(`Expected a glyph class, not the glyph name ${t.v}`, t.loc);
      return { glyphs: [this.glyphName(t)], single: true };
    }
    if (t.t === 'cid') throw new FeaError('CIDs (\\123) are for CID-keyed fonts and are not supported', t.loc);
    if (t.t === 'class') return { glyphs: this.classRef(t), single: false };
    if (t.t !== 'sym' || t.v !== '[') throw new FeaError('Expected a glyph or glyph class', t.loc);
    const out = [];
    while (!this.isSym(']')) {
      const g = this.next();
      if (g.t === 'class') { for (const n of this.classRef(g)) out.push(n); continue; }
      if (g.t === 'cid') throw new FeaError('CIDs (\\123) are for CID-keyed fonts and are not supported', g.loc);
      if (g.t !== 'name') throw new FeaError('Expected a glyph name in the class', g.loc);
      if (this.isSym('-')) {
        // a - z, with spaces around the hyphen.
        this.i++;
        const end = this.next();
        if (end.t !== 'name') throw new FeaError('Expected a glyph name after - in a range', end.loc);
        for (const n of glyphRange(g.v, end.v, g.loc)) out.push(n);
        continue;
      }
      if (g.v.includes('-') && !g.escaped && !this.glyphs.has(g.v)) {
        for (const n of this.hyphenRange(g)) out.push(n);
        continue;
      }
      out.push(this.glyphName(g));
    }
    this.sym(']');
    return { glyphs: out, single: false };
  }

  glyphName(t) {
    if (t.t !== 'name') throw new FeaError('Expected a glyph name', t.loc);
    return t.v;
  }

  /** a-z written without spaces: a range when exactly one split names two glyphs of the font. */
  hyphenRange(t) {
    const parts = t.v.split('-');
    const splits = [];
    for (let k = 1; k < parts.length; k++) {
      const a = parts.slice(0, k).join('-'), b = parts.slice(k).join('-');
      if (this.glyphs.has(a) && this.glyphs.has(b)) splits.push([a, b]);
    }
    if (splits.length === 1) return glyphRange(splits[0][0], splits[0][1], t.loc);
    if (splits.length > 1) throw new FeaError(`Ambiguous glyph range ${t.v}; write it with spaces around the hyphen`, t.loc);
    // Not a range of glyphs in the font: let the builder report the missing glyph by name.
    return [t.v];
  }

  classRef(t) {
    const c = this.resolve('classes', t.v);
    if (c) return c;
    if (this.markClasses.has(t.v)) return this.markClasses.get(t.v).flatMap((d) => d.glyphs);
    throw new FeaError(`Unknown glyph class @${t.v}`, t.loc);
  }

  /** <anchor x y>, <anchor x y contourpoint n>, <anchor NULL>, <anchor name>; null for NULL. */
  anchor() {
    const loc = this.sym('<').loc;
    this.keyword('anchor');
    if (this.isName()) {
      const name = this.name();
      this.sym('>');
      if (name === 'NULL') return null;
      const a = this.resolve('anchors', name);
      if (!a) throw new FeaError(`Unknown anchor "${name}"`, loc);
      return { x: a.x, y: a.y, point: a.point };
    }
    const x = this.coordinate(), y = this.coordinate();
    let point = null;
    if (this.isName('contourpoint')) { this.i++; point = this.number(); }
    if (this.isSym('<')) throw new FeaError('Device tables in anchors are not compiled yet', this.loc);
    this.sym('>');
    return { x, y, point };
  }

  /** A value record: a number (format A) or <x y xAdv yAdv>, <NULL>, <name>. */
  valueRecord(vertical) {
    const t = this.peek();
    if (t.t === 'num' || (t.t === 'sym' && t.v === '(')) {
      const v = this.coordinate();
      return vertical ? { yAdvance: v, vertical } : { xAdvance: v, vertical };
    }
    const loc = this.sym('<').loc;
    if (this.isName()) {
      const name = this.name();
      this.sym('>');
      if (name === 'NULL') return { vertical };
      const v = this.resolve('values', name);
      if (!v) throw new FeaError(`Unknown valueRecordDef "${name}"`, loc);
      return { ...v, vertical };
    }
    const xPlacement = this.coordinate(), yPlacement = this.coordinate(), xAdvance = this.coordinate(), yAdvance = this.coordinate();
    if (this.isSym('<')) throw new FeaError('Device tables in value records are not compiled yet', this.loc);
    this.sym('>');
    return { xPlacement, yPlacement, xAdvance, yAdvance, vertical };
  }

  isValueNext() {
    const t = this.peek();
    if (t?.t === 'num' || (t?.t === 'sym' && t.v === '(')) return true;
    return t?.t === 'sym' && t.v === '<' && !(this.peek(1)?.t === 'name' && this.peek(1).v === 'anchor');
  }

  /**
   * conditionset NAME { tag min max; ... } NAME; with user coordinates, as feaLib 4.69.1
   * parse_conditionset_ reads it.
   */
  conditionset() {
    const loc = this.keyword('conditionset').loc;
    const name = this.name();
    this.sym('{');
    /** @type {Record<string, [number, number]>} */
    const conditions = {};
    while (!this.isSym('}')) {
      const t = this.next();
      if (t.t !== 'name') throw new FeaError('Expected an axis name', t.loc);
      if (Object.prototype.hasOwnProperty.call(conditions, t.v)) throw new FeaError(`Repeated condition for axis ${t.v}`, t.loc);
      const bound = () => { const n = this.next(); if (n.t !== 'num' && n.t !== 'float') throw new FeaError('Expected a number', n.loc); return n.v; };
      conditions[t.v] = [bound(), bound()];
      this.semi();
    }
    this.sym('}');
    const end = this.name();
    if (end !== name) throw new FeaError(`Expected "${name}" to close the conditionset`, loc);
    this.semi();
    return { type: 'conditionset', name, conditions, loc };
  }

  /** A feature block, or with variation, `variation TAG CONDITIONSET { ... } TAG;` (feaLib parse_feature_block_). */
  feature(variation = false) {
    const loc = this.keyword(variation ? 'variation' : 'feature').loc;
    const tag = this.tag();
    const conditionset = variation ? this.name() : null;
    let useExtension = false;
    if (this.isName('useExtension')) { this.i++; useExtension = true; }
    this.sym('{');
    this.vertical = VERTICAL.has(tag);
    this.enter();
    const statements = this.block(tag);
    this.leave();
    this.vertical = false;
    this.sym('}');
    const end = this.tag();
    if (end !== tag) throw new FeaError(`Expected "${tag.trim()}" to close the ${variation ? 'variation' : 'feature'} block`, loc);
    this.semi();
    return variation ? { type: 'variation', tag, conditionset, useExtension, statements, loc } : { type: 'feature', tag, useExtension, statements, loc };
  }

  lookupBlockOrRef(feature) {
    const loc = this.keyword('lookup').loc;
    const name = this.name();
    if (this.isSym(';')) {
      this.i++;
      if (!this.lookups.has(name)) throw new FeaError(`Unknown lookup "${name}"`, loc);
      return { type: 'lookupRef', name, loc };
    }
    let useExtension = false;
    if (this.isName('useExtension')) { this.i++; useExtension = true; }
    if (this.lookups.has(name)) throw new FeaError(`Lookup "${name}" has already been defined`, loc);
    this.sym('{');
    this.enter();
    const statements = this.block(feature, true);
    this.leave();
    this.sym('}');
    const end = this.name();
    if (end !== name) throw new FeaError(`Expected "${name}" to close the lookup block`, loc);
    this.semi();
    this.lookups.add(name);
    return { type: 'lookup', name, useExtension, statements, loc };
  }

  /** Statements inside a feature or lookup block, up to its closing brace. */
  block(feature, inLookup = false) {
    const out = [];
    while (!this.isSym('}')) {
      const t = this.tok;
      if (!t) throw new FeaError('Expected } to close the block', this.loc);
      if (t.t === 'comment') { this.i++; if (!inLookup) out.push({ type: 'automatic', loc: t.loc }); continue; }
      if (t.t === 'sym' && t.v === ';') { this.i++; continue; }
      if (t.t === 'class') { out.push(this.classDef()); continue; }
      if (t.t !== 'name') throw new FeaError('Expected a statement', t.loc);
      const v = t.v;
      if (v === 'sub' || v === 'substitute' || v === 'rsub' || v === 'reversesub') out.push(this.substitute());
      else if (v === 'pos' || v === 'position') out.push(this.position(false));
      else if (v === 'enum' || v === 'enumerate') { this.i++; if (!this.isName(['pos', 'position'])) throw new FeaError('Expected "pos" after "enum"', t.loc); out.push(this.position(true)); }
      else if (v === 'ignore') out.push(this.ignore());
      else if (v === 'lookup') {
        if (inLookup) throw new FeaError('Lookup blocks cannot be nested', t.loc);
        out.push(this.lookupBlockOrRef(feature));
      } else if (v === 'lookupflag') out.push(this.lookupflag());
      else if (v === 'script') { this.i++; out.push({ type: 'script', script: this.tag(), loc: t.loc }); this.semi(); }
      else if (v === 'language') out.push(this.language());
      else if (v === 'subtable') { this.i++; this.semi(); out.push({ type: 'subtable', loc: t.loc }); }
      else if (v === 'markClass') out.push(this.markClass());
      else if (v === 'anchorDef') this.anchorDef();
      else if (v === 'valueRecordDef') this.valueRecordDef();
      else if (v === 'feature') {
        this.i++;
        out.push({ type: 'featureRef', tag: this.tag(), loc: t.loc });
        this.semi();
      } else if (v === 'parameters') out.push(this.sizeParameters());
      else if (v === 'sizemenuname') { this.i++; out.push({ type: 'sizemenuname', ...this.nameRecord(), loc: t.loc }); this.semi(); }
      else if (v === 'featureNames') out.push(this.featureNames());
      else if (v === 'cvParameters') out.push(this.cvParameters());
      else if (v === 'conditionset' || v === 'variation') throw new FeaError(`"${v}" goes at the top level of the file, outside any feature or lookup block`, t.loc);
      else throw new FeaError(`Unexpected "${v}" in a ${inLookup ? 'lookup' : 'feature'} block`, t.loc);
    }
    return out;
  }

  language() {
    const loc = this.keyword('language').loc;
    // Several tags in one statement (`language TRK AZE CRT;`) name several language systems, as
    // feaLib 4.69.1 parse_language_ reads them.
    const langs = [this.tag()];
    const flags = ['exclude_dflt', 'excludeDFLT', 'include_dflt', 'includeDFLT', 'required'];
    while (this.peek()?.t === 'name' && !flags.includes(this.peek().v)) langs.push(this.tag());
    if (langs.length > 1 && langs.includes('dflt')) throw new FeaError('"dflt" must be the only tag in a language statement', loc);
    const lang = [...new Set(langs)];
    let includeDefault = true, required = false;
    if (this.isName(['exclude_dflt', 'excludeDFLT'])) { this.i++; includeDefault = false; }
    else if (this.isName(['include_dflt', 'includeDFLT'])) this.i++;
    if (this.isName('required')) { this.i++; required = true; }
    this.semi();
    return { type: 'language', lang, includeDefault, required, loc };
  }

  lookupflag() {
    const loc = this.keyword('lookupflag').loc;
    if (this.peek()?.t === 'num') { const value = this.number(); this.semi(); return { type: 'lookupflag', value, markAttach: null, markFilter: null, loc }; }
    const flags = { RightToLeft: 1, IgnoreBaseGlyphs: 2, IgnoreLigatures: 4, IgnoreMarks: 8 };
    let value = 0, markAttach = null, markFilter = null, seen = false;
    const once = new Set();
    while (!this.isSym(';')) {
      const t = this.next();
      if (t.t !== 'name') throw new FeaError('Expected a lookupflag', t.loc);
      if (once.has(t.v)) throw new FeaError(`${t.v} can be specified only once`, t.loc);
      once.add(t.v);
      if (t.v === 'MarkAttachmentType') markAttach = this.glyphClass({ glyphName: false }).glyphs;
      else if (t.v === 'UseMarkFilteringSet') markFilter = this.glyphClass({ glyphName: false }).glyphs;
      else if (t.v in flags) { value |= flags[t.v]; seen = true; }
      else throw new FeaError(`"${t.v}" is not a recognized lookupflag`, t.loc);
    }
    this.semi();
    if (!seen && !markAttach && !markFilter) throw new FeaError('lookupflag must have a value', loc);
    return { type: 'lookupflag', value, markAttach, markFilter, loc };
  }

  /**
   * prefix, marked glyphs, lookups, values and suffix of a rule, as feaLib's parse_glyph_pattern_:
   * with no ' marks, every glyph is in `glyphs`.
   */
  pattern(vertical) {
    const prefix = [], glyphs = [], suffix = [], values = [], lookups = [];
    let hasMarks = false;
    while (!(this.isName(['by', 'from']) || this.isSym(';') || this.isSym(','))) {
      const gc = this.glyphClass({ glyphName: true });
      let marked = false;
      if (this.isSym("'")) { this.i++; hasMarks = marked = true; }
      if (marked) {
        if (suffix.length) throw new FeaError("Unsupported contextual target sequence: at most one run of marked (') glyph/class names allowed", this.loc);
        glyphs.push(gc);
      } else if (glyphs.length) suffix.push(gc);
      else prefix.push(gc);
      values.push(this.isValueNext() ? this.valueRecord(vertical) : null);
      let list = null;
      while (this.isName('lookup')) {
        const lt = this.next();
        if (!marked) throw new FeaError('Lookups can only follow marked glyphs', lt.loc);
        const name = this.name();
        if (!this.lookups.has(name)) throw new FeaError(`Unknown lookup "${name}"`, lt.loc);
        (list ??= []).push(name);
      }
      if (marked) lookups.push(list);
    }
    if (!glyphs.length && !suffix.length) return { prefix: [], glyphs: prefix, suffix: [], values, lookups: prefix.map(() => null), hasMarks };
    if (values.slice(0, prefix.length).some(Boolean)) throw new FeaError('Positioning cannot be applied in the backtrack glyph sequence, before the marked glyph sequence', this.loc);
    const marked = values.slice(prefix.length, prefix.length + glyphs.length);
    let vals;
    if (marked.some(Boolean)) {
      if (values.slice(prefix.length + glyphs.length).some(Boolean)) throw new FeaError('Positioning values are allowed only in the marked glyph sequence, or after the final glyph node when only one glyph node is marked', this.loc);
      vals = marked;
    } else if (values.at(-1)) {
      if (glyphs.length > 1 || values.slice(0, -1).some(Boolean)) throw new FeaError('Positioning values are allowed only in the marked glyph sequence, or after the final glyph node when only one glyph node is marked', this.loc);
      vals = values.slice(-1);
    } else if (values.some(Boolean)) {
      throw new FeaError('Positioning values are allowed only in the marked glyph sequence, or after the final glyph node when only one glyph node is marked', this.loc);
    } else vals = marked;
    return { prefix, glyphs, suffix, values: vals, lookups, hasMarks };
  }

  substitute() {
    const t = this.next();
    const loc = t.loc;
    const reverse = t.v === 'rsub' || t.v === 'reversesub';
    const p = this.pattern(false);
    if (p.values.some(Boolean)) throw new FeaError('Substitution statements cannot contain values', loc);
    let keyword = null, replacement = [];
    if (this.isName('by')) {
      keyword = 'by'; this.i++;
      while (!this.isSym(';')) replacement.push(this.glyphClass({ glyphName: true, allowNull: true }));
    } else if (this.isName('from')) {
      keyword = 'from'; this.i++;
      replacement = [this.glyphClass({ glyphName: false })];
    }
    this.semi();
    const numLookups = p.lookups.filter(Boolean).length;
    if (!replacement.length && !numLookups) throw new FeaError('Expected "by", "from" or explicit lookup references', loc);
    const { prefix, glyphs: old, suffix, hasMarks } = p;
    const base = { prefix: prefix.map((g) => g.glyphs), suffix: suffix.map((g) => g.glyphs), forceChain: hasMarks, loc };
    if (keyword === 'from') {
      if (reverse) throw new FeaError('Reverse chaining substitutions do not support "from"', loc);
      if (old.length !== 1 || old[0].glyphs.length !== 1) throw new FeaError('Expected a single glyph before "from"', loc);
      return { type: 'alternateSubst', ...base, glyph: old[0].glyphs[0], alternates: replacement[0].glyphs };
    }
    let deletion = false;
    if (replacement.length === 1 && replacement[0].null) {
      if (reverse) throw new FeaError('Reverse chaining substitutions do not support glyph deletion', loc);
      replacement = []; deletion = true;
    }
    if (!reverse && old.length === 1 && replacement.length === 1 && !numLookups) {
      const from = old[0].glyphs;
      let to = replacement[0].glyphs;
      if (to.length === 1) to = from.map(() => to[0]);
      if (from.length !== to.length) throw new FeaError(`Expected a glyph class with ${from.length} elements after "by", but found a glyph class with ${to.length} elements`, loc);
      return { type: 'singleSubst', ...base, mapping: from.map((g, k) => [g, to[k]]) };
    }
    if (deletion && old.length === 1 && !numLookups) {
      return { type: 'multipleSubst', ...base, mapping: old[0].glyphs.map((g) => [g, []]) };
    }
    if (!reverse && old.length === 1 && replacement.length > 1 && !numLookups) {
      const from = old[0].glyphs;
      for (const r of replacement) {
        if (!r.glyphs.length) throw new FeaError('Empty class in replacement', loc);
        if (r.glyphs.length !== 1 && r.glyphs.length !== from.length) throw new FeaError(`Expected a glyph class with 1 or ${from.length} elements after "by", but found a glyph class with ${r.glyphs.length} elements`, loc);
      }
      return { type: 'multipleSubst', ...base, mapping: from.map((g, k) => [g, replacement.map((r) => (r.glyphs.length === 1 ? r.glyphs[0] : r.glyphs[k]))]) };
    }
    if (!reverse && old.length > 1 && replacement.length === 1 && replacement[0].glyphs.length === 1 && !numLookups) {
      return { type: 'ligatureSubst', ...base, glyphs: old.map((g) => g.glyphs), replacement: replacement[0].glyphs[0] };
    }
    if (reverse) {
      if (old.length !== 1) throw new FeaError('In reverse chaining single substitutions, only a single glyph or glyph class can be replaced', loc);
      if (replacement.length !== 1) throw new FeaError('In reverse chaining single substitutions, the replacement (after "by") must be a single glyph or glyph class', loc);
      if (numLookups) throw new FeaError('Reverse chaining substitutions cannot call named lookups', loc);
      const from = [...old[0].glyphs].sort();
      let to = [...replacement[0].glyphs].sort();
      if (to.length === 1) to = from.map(() => to[0]);
      if (from.length !== to.length) throw new FeaError(`Expected a glyph class with ${from.length} elements after "by", but found a glyph class with ${to.length} elements`, loc);
      return { type: 'reverseSubst', ...base, mapping: from.map((g, k) => [g, to[k]]) };
    }
    if (old.length > 1 && replacement.length > 1) throw new FeaError('Direct substitution of multiple glyphs by multiple glyphs is not supported', loc);
    if (replacement.length || deletion) throw new FeaError('Invalid substitution statement', loc);
    return { type: 'chainSubst', ...base, glyphs: old.map((g) => g.glyphs), lookups: p.lookups };
  }

  position(enumerated) {
    const t = this.next();
    const loc = t.loc;
    const vertical = this.vertical;
    if (this.isName('cursive')) {
      this.i++;
      if (enumerated) throw new FeaError('"enumerate" is not allowed with cursive attachment positioning', loc);
      const glyphs = this.glyphClass({ glyphName: true }).glyphs;
      const entry = this.anchor(), exit = this.anchor();
      this.semi();
      return { type: 'cursivePos', glyphs, entry, exit, loc };
    }
    if (this.isName('base') || this.isName('mark')) {
      const kind = this.name();
      if (enumerated) throw new FeaError(`"enumerate" is not allowed with mark-to-${kind} attachment positioning`, loc);
      const bases = this.glyphClass({ glyphName: true }).glyphs;
      const marks = this.anchorMarks();
      this.semi();
      return { type: kind === 'base' ? 'markBasePos' : 'markMarkPos', bases, marks, loc };
    }
    if (this.isName('ligature')) {
      this.i++;
      if (enumerated) throw new FeaError('"enumerate" is not allowed with mark-to-ligature attachment positioning', loc);
      const ligatures = this.glyphClass({ glyphName: true }).glyphs;
      const components = [this.anchorMarks()];
      while (this.isName('ligComponent')) { this.i++; components.push(this.anchorMarks()); }
      this.semi();
      return { type: 'markLigPos', ligatures, components, loc };
    }
    const p = this.pattern(vertical);
    this.semi();
    const prefix = p.prefix.map((g) => g.glyphs), suffix = p.suffix.map((g) => g.glyphs);
    if (p.lookups.some(Boolean)) {
      if (p.values.some(Boolean)) throw new FeaError('If "lookup" is present, no values must be specified', loc);
      return { type: 'chainPos', prefix, glyphs: p.glyphs.map((g) => g.glyphs), suffix, lookups: p.lookups, loc };
    }
    if (!p.prefix.length && !p.suffix.length && p.glyphs.length === 2 && !p.hasMarks) {
      const values = [...p.values];
      if (values[0] == null) values.reverse();
      const [a, b] = p.glyphs;
      return { type: 'pairPos', glyphs1: a.glyphs, glyphs2: b.glyphs, value1: values[0], value2: values[1], specific: a.single && b.single, enumerated, loc };
    }
    if (enumerated) throw new FeaError('"enumerate" is only allowed with pair positionings', loc);
    return { type: 'singlePos', prefix, suffix, pos: p.glyphs.map((g, k) => [g.glyphs, p.values[k] ?? null]), forceChain: p.hasMarks, loc };
  }

  /** <anchor> mark @CLASS, repeated; a NULL anchor takes no mark class. */
  anchorMarks() {
    const out = [];
    while (this.isSym('<')) {
      const anchor = this.anchor();
      if (!anchor) { out.push({ anchor: null, markClass: null }); continue; }
      this.keyword('mark');
      const ct = this.next();
      if (ct.t !== 'class' || !this.markClasses.has(ct.v)) throw new FeaError(`Unknown mark class ${ct.t === 'class' ? '@' + ct.v : ''}`, ct.loc);
      out.push({ anchor, markClass: ct.v });
    }
    return out;
  }

  ignore() {
    const loc = this.keyword('ignore').loc;
    const kind = this.name();
    if (!['sub', 'substitute', 'pos', 'position'].includes(kind)) throw new FeaError('Expected "substitute" or "position"', loc);
    const rules = [];
    for (;;) {
      const p = this.pattern(false);
      if (p.lookups.some(Boolean)) throw new FeaError(`No lookups can be specified for "ignore ${kind}"`, loc);
      let { prefix, glyphs, suffix } = p;
      if (!p.hasMarks) { suffix = glyphs.slice(1); glyphs = glyphs.slice(0, 1); }
      rules.push({ prefix: prefix.map((g) => g.glyphs), glyphs: glyphs.map((g) => g.glyphs), suffix: suffix.map((g) => g.glyphs) });
      if (this.isSym(',')) { this.i++; continue; }
      break;
    }
    this.semi();
    return { type: kind.startsWith('sub') ? 'ignoreSubst' : 'ignorePos', rules, loc };
  }

  /** name [platform [encoding language]] "string", as a record with the default Windows English IDs. */
  nameRecord() {
    let platformID = 3, encodingID = 1, languageID = 0x409;
    if (this.peek()?.t === 'num') {
      platformID = this.number();
      if (platformID !== 1 && platformID !== 3) throw new FeaError(`Expected platform id 1 or 3, not ${platformID}`, this.loc);
      if (this.peek()?.t === 'num') { encodingID = this.number(); languageID = this.number(); }
      else if (platformID === 1) { encodingID = 0; languageID = 0; }
    }
    const raw = this.string();
    return { platformID, encodingID, languageID, string: unescapeName(raw, platformID) };
  }

  featureNames() {
    const loc = this.keyword('featureNames').loc;
    this.sym('{');
    const names = [];
    while (!this.isSym('}')) {
      if (this.isSym(';')) { this.i++; continue; }
      this.keyword('name');
      names.push(this.nameRecord());
      this.semi();
    }
    this.sym('}');
    this.semi();
    return { type: 'featureNames', names, loc };
  }

  cvParameters() {
    const loc = this.keyword('cvParameters').loc;
    this.sym('{');
    const out = { type: 'cvParameters', label: [], tooltip: [], sample: [], params: [], characters: [], loc };
    const blocks = { FeatUILabelNameID: 'label', FeatUITooltipTextNameID: 'tooltip', SampleTextNameID: 'sample', ParamUILabelNameID: 'params' };
    while (!this.isSym('}')) {
      if (this.isSym(';')) { this.i++; continue; }
      const t = this.next();
      if (t.t === 'name' && t.v in blocks) {
        this.sym('{');
        const names = [];
        while (!this.isSym('}')) {
          if (this.isSym(';')) { this.i++; continue; }
          this.keyword('name'); names.push(this.nameRecord()); this.semi();
        }
        this.sym('}');
        this.semi();
        if (blocks[t.v] === 'params') out.params.push(names); else out[blocks[t.v]] = names;
      } else if (t.t === 'name' && t.v === 'Character') {
        const c = this.next();
        if (c.t !== 'num') throw new FeaError('Expected a character code', c.loc);
        out.characters.push(c.v);
        this.semi();
      } else throw new FeaError(`Unexpected "${t.v}" in cvParameters`, t.loc);
    }
    this.sym('}');
    this.semi();
    return out;
  }

  sizeParameters() {
    const loc = this.keyword('parameters').loc;
    const designSize = this.decipoints(), subfamily = this.number();
    let rangeStart = 0, rangeEnd = 0;
    if (!this.isSym(';')) { rangeStart = this.decipoints(); rangeEnd = this.decipoints(); }
    this.semi();
    return { type: 'sizeParameters', designSize, subfamily, rangeStart, rangeEnd, loc };
  }

  table() {
    const loc = this.keyword('table').loc;
    const t = this.next();
    let tag = String(t.v);
    // OS/2 lexes as OS/2 (a name with a slash); keep it whole.
    if (tag === 'OS' && this.isSym('/')) tag += this.next().v + this.next().v;
    tag = tag.padEnd(4, ' ').trim();
    this.sym('{');
    let out = null;
    if (tag === 'GDEF') out = this.gdefTable(loc);
    else if (tag === 'name') out = this.nameTable(loc);
    else if (UNSUPPORTED_TABLES.has(tag)) {
      let depth = 1;
      while (depth) { const x = this.next(); if (x.t === 'sym' && x.v === '{') depth++; if (x.t === 'sym' && x.v === '}') depth--; }
      this.i--;
      out = { type: 'skippedTable', tag, loc };
    } else throw new FeaError(`Unknown table "${tag}" in features.fea`, loc);
    this.sym('}');
    const end = this.next();
    if (String(end.v).replace(/\s/g, '') !== tag && !(tag === 'OS/2' && end.v === 'OS/2')) throw new FeaError(`Expected "${tag}" to close the table block`, end.loc);
    this.semi();
    return out;
  }

  gdefTable(loc) {
    const out = { type: 'gdef', classes: null, attach: [], caretsByPos: [], caretsByIndex: [], loc };
    while (!this.isSym('}')) {
      if (this.isSym(';')) { this.i++; continue; }
      const t = this.next();
      if (t.t !== 'name') throw new FeaError('Expected a GDEF statement', t.loc);
      if (t.v === 'GlyphClassDef') {
        const groups = [];
        for (let k = 0; k < 4; k++) {
          if (k) this.sym(',');
          groups.push(this.isSym(',') || this.isSym(';') ? [] : this.glyphClass({ glyphName: false }).glyphs);
        }
        this.semi();
        out.classes = { base: groups[0], ligature: groups[1], mark: groups[2], component: groups[3], loc: t.loc };
      } else if (t.v === 'Attach') {
        const glyphs = this.glyphClass({ glyphName: true }).glyphs;
        const points = [];
        while (this.peek()?.t === 'num') points.push(this.number());
        this.semi();
        out.attach.push({ glyphs, points });
      } else if (t.v === 'LigatureCaretByPos' || t.v === 'LigatureCaretByIndex') {
        const glyphs = this.glyphClass({ glyphName: true }).glyphs;
        const carets = [];
        while (this.peek()?.t === 'num') carets.push(this.number());
        this.semi();
        (t.v === 'LigatureCaretByPos' ? out.caretsByPos : out.caretsByIndex).push({ glyphs, carets });
      } else throw new FeaError(`Unknown GDEF statement "${t.v}"`, t.loc);
    }
    return out;
  }

  nameTable(loc) {
    const out = { type: 'nameTable', records: [], loc };
    while (!this.isSym('}')) {
      if (this.isSym(';')) { this.i++; continue; }
      this.keyword('nameid');
      const nameID = this.number();
      const r = this.nameRecord();
      this.semi();
      out.records.push({ nameID, ...r });
    }
    return out;
  }
}

/**
 * Mac OS Roman, bytes 0x80 to 0xFF, as Python's mac_roman codec has them (checked 12 December 2026),
 * which fontTools uses for Macintosh name records with encoding 0.
 */
export const MAC_ROMAN_HIGH = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›\ufb01\ufb02‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ';

/**
 * Name strings: \\XXXX (Windows, UTF-16 code units in hex) or \\XX (Macintosh, one byte, read as
 * Mac OS Roman, as feaLib does) escapes.
 */
function unescapeName(s, platformID) {
  if (platformID === 3) return s.replace(/\\([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return s.replace(/\\([0-9a-fA-F]{2})/g, (_, h) => { const b = parseInt(h, 16); return b < 128 ? String.fromCharCode(b) : MAC_ROMAN_HIGH[b - 128]; });
}

/** The syntax tree of a feature file. include(path, fromFile) returns { text, file } or null. */
export function parseFea(text, { glyphs = new Set(), file = 'features.fea', include = null } = {}) {
  const tokens = lex(text, file, include);
  return new Parser(tokens, glyphs).parse();
}
