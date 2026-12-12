// The ASCII property list that .glyphs files use (the OpenStep format):
//
//   { key = value; "quoted key" = "a \"string\""; list = (1, (2,3,l), ""); data = <4142>; }
//
// parseOpenStep() keeps every scalar as a string, quoted or not, so the caller decides
// by key what is a number: Glyphs 2 writes unicodes as hex text ("0041") and
// Glyphs 3 as decimal (65), and a glyph called 1 is still a name.
// Data (<hex>) comes back as { data: Uint8Array }.
//
// writeOpenStep() takes plain objects, arrays, strings, numbers and booleans, and
// writes them the way Glyphs 3 does: one key per line, arrays of scalars
// inline ("(329,0)"), keys in the order given.

const UNQUOTED = /[A-Za-z0-9_.$/+-]/;

/** Parse .glyphs text into plain data. Throws with a line number on a syntax error. */
export function parseOpenStep(text) {
  let i = 0;
  const n = text.length;
  const fail = (msg) => {
    const line = text.slice(0, i).split('\n').length;
    throw new Error(`.glyphs: ${msg} at line ${line}`);
  };
  const skip = () => {
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (text.startsWith('//', i)) { while (i < n && text[i] !== '\n') i++; continue; }
      if (text.startsWith('/*', i)) { const e = text.indexOf('*/', i + 2); if (e < 0) fail('unclosed comment'); i = e + 2; continue; }
      return;
    }
  };
  function value() {
    skip();
    const c = text[i];
    if (c === '{') return dict();
    if (c === '(') return array();
    if (c === '"') return quoted();
    if (c === '<') return data();
    if (c !== undefined && UNQUOTED.test(c)) { const s = i; while (i < n && UNQUOTED.test(text[i])) i++; return text.slice(s, i); }
    fail(c === undefined ? 'unexpected end of file' : `unexpected "${c}"`);
  }
  function dict() {
    i++;
    const out = {};
    for (;;) {
      skip();
      if (text[i] === '}') { i++; return out; }
      const key = value();
      if (typeof key !== 'string') fail('a key must be a string');
      skip();
      if (text[i] !== '=') fail(`expected "=" after ${key}`);
      i++;
      out[key] = value();
      skip();
      if (text[i] === ';') i++;
      else if (text[i] !== '}') fail(`expected ";" after the value of ${key}`);
    }
  }
  function array() {
    i++;
    const out = [];
    for (;;) {
      skip();
      if (text[i] === ')') { i++; return out; }
      out.push(value());
      skip();
      if (text[i] === ',') i++;
      else if (text[i] !== ')') fail('expected "," or ")" in a list');
    }
  }
  function quoted() {
    i++;
    let out = '';
    for (;;) {
      if (i >= n) fail('unclosed string');
      const c = text[i++];
      if (c === '"') return out;
      if (c !== '\\') { out += c; continue; }
      const e = text[i++];
      if (e === 'n') out += '\n';
      else if (e === 't') out += '\t';
      else if (e === 'r') out += '\r';
      else if (e === 'U' || e === 'u') { const h = /^[0-9A-Fa-f]{4}/.exec(text.slice(i))?.[0]; if (!h) fail('bad \\U escape'); out += String.fromCharCode(parseInt(h, 16)); i += 4; }
      else if (/[0-7]/.test(e)) { const o = /^[0-7]{1,3}/.exec(text.slice(i - 1))[0]; out += String.fromCharCode(parseInt(o, 8)); i += o.length - 1; }
      else out += e; // \" \\ and anything else stand for themselves
    }
  }
  function data() {
    const e = text.indexOf('>', i);
    if (e < 0) fail('unclosed data');
    const hex = text.slice(i + 1, e).replace(/\s+/g, '');
    i = e + 1;
    if (hex.length % 2 || /[^0-9A-Fa-f]/.test(hex)) fail('bad data');
    return { data: Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16)) };
  }
  const out = value();
  skip();
  if (i < n) fail('text after the end');
  return out;
}

/** Write plain data as .glyphs text. Values that are undefined or null are left out. */
export function writeOpenStep(value) {
  return `${val(value)}\n`;
}

const BARE = /^[A-Za-z0-9_.]+$/;
const NUMERIC = /^-?(\d+\.?\d*|\.\d+)$/;

function str(s) {
  // Glyphs leaves names and numbers bare, and quotes anything else; a string that
  // looks like a number is quoted so it reads back as text (a glyph called "1").
  if (BARE.test(s) && !NUMERIC.test(s)) return s;
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function openstepNumber(x) {
  if (!Number.isFinite(x)) throw new Error(`.glyphs: cannot write ${x}`);
  return String(Math.round(x * 1e5) / 1e5);
}

function scalar(v) {
  if (typeof v === 'number') return openstepNumber(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'string') return str(v);
  if (v && v.data instanceof Uint8Array) return `<${[...v.data].map((b) => b.toString(16).padStart(2, '0')).join('')}>`;
  return null;
}

function val(v) {
  const s = scalar(v);
  if (s !== null) return s;
  if (Array.isArray(v)) {
    if (v.every((x) => scalar(x) !== null)) return `(${v.map(scalar).join(',')})`;
    return `(\n${v.map(val).join(',\n')}\n)`;
  }
  if (v && typeof v === 'object') {
    const lines = Object.entries(v).filter(([, x]) => x !== undefined && x !== null).map(([k, x]) => `${str(k)} = ${val(x)};`);
    return `{\n${lines.join('\n')}\n}`;
  }
  throw new Error(`.glyphs: cannot write ${typeof v}`);
}
