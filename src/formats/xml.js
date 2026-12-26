// A small XML reader and writer for the UFO and designspace files. It runs in
// workers, where DOMParser does not exist, and in Node for tests.
//
// parseXML(text) returns the root element:
//   Element { name, attrs: { [name]: string }, children: [Element | string], start, end }
// Text children are strings with entities decoded. Comments, processing
// instructions and the doctype are skipped. start and end are offsets into the
// source, so a caller can keep an element it does not understand byte for byte.
// An error has the offset of its place, as plist.js's errors do.
//
// parseXML(text, { only: true }) stops where a second element follows the root, which is then no XML file; without it the
// last one is returned, since some callers read a piece of a file.
//
// parseXML(text, { keepAll: true }) returns the whole file instead, for a caller that asks what a file holds
// (src/store/lostItems.js): { name: '#document', ... } whose children are the root element and what is beside it. A
// comment, an instruction, a doctype with declarations of its own and text outside the root are then elements
// too, named #comment, #instruction, #doctype and #text, with their source text as the only child.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

export const escapeText = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export const escapeAttr = (s) => String(s).replace(/[&<>"\n\r\t]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\n': '&#10;', '\r': '&#13;', '\t': '&#9;' }[c]));

/** @param {string} text @param {{ keepAll?: boolean, only?: boolean }} [opts] @returns {any} */
export function parseXML(text, { keepAll = false, only = false } = {}) {
  let i = 0;
  const n = text.length;
  /** @type {any[]} */
  const stack = [];
  let root = null;
  const file = { name: '#document', attrs: {}, children: /** @type {any[]} */ ([]), start: 0, end: n };
  /** What the readers skip, as an element. @param {string} name @param {number} start @param {number} end */
  const aside = (name, start, end) => { if (keepAll) (stack[stack.length - 1] ?? file).children.push({ name, attrs: {}, children: [text.slice(start, end)], start, end }); };

  const fail = (msg) => { throw Object.assign(new Error(`XML: ${msg} at offset ${i}`), { offset: i }); };

  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) { pushText(text.slice(i)); break; }
    if (lt > i) pushText(text.slice(i, lt));
    i = lt;
    if (text.startsWith('<!--', i)) { const e = text.indexOf('-->', i + 4); if (e < 0) fail('unclosed comment'); aside('#comment', i, e + 3); i = e + 3; continue; }
    if (text.startsWith('<![CDATA[', i)) {
      const e = text.indexOf(']]>', i + 9); if (e < 0) fail('unclosed CDATA');
      if (stack.length) stack[stack.length - 1].children.push(text.slice(i + 9, e));
      i = e + 3; continue;
    }
    if (text.startsWith('<?', i)) { const e = text.indexOf('?>', i + 2); if (e < 0) fail('unclosed processing instruction'); if (!/^<\?xml\s/.test(text.slice(i, i + 6))) aside('#instruction', i, e + 2); i = e + 2; continue; }
    if (text.startsWith('<!', i)) { const e = skipDecl(i); if (text.slice(i, e).includes('[')) aside('#doctype', i, e); i = e; continue; }
    if (text[i + 1] === '/') {
      const e = text.indexOf('>', i);
      if (e < 0) fail('unclosed end tag');
      const name = text.slice(i + 2, e).trim();
      const el = stack.pop();
      if (!el || el.name !== name) fail(`end tag </${name}> does not match <${el?.name}>`);
      el.end = e + 1;
      i = e + 1;
      if (!stack.length) { root = el; file.children.push(el); }
      continue;
    }
    // start tag
    if (only && root) throw Object.assign(new Error(`XML: another element follows <${root.name}>, at offset ${i}`), { offset: i, second: true });
    const start = i;
    i++;
    const nameStart = i;
    while (i < n && !/[\s/>]/.test(text[i])) i++;
    const el = { name: text.slice(nameStart, i), attrs: {}, children: [], start, end: -1 };
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (text[i] === '/' && text[i + 1] === '>') { i += 2; el.end = i; break; }
      if (text[i] === '>') { i++; break; }
      if (i >= n) fail('unclosed start tag');
      const an = i;
      while (i < n && !/[\s=/>]/.test(text[i])) i++;
      const attrName = text.slice(an, i);
      while (/\s/.test(text[i])) i++;
      if (text[i] !== '=') fail(`attribute ${attrName} has no value`);
      i++;
      while (/\s/.test(text[i])) i++;
      const q = text[i];
      if (q !== '"' && q !== "'") fail('attribute value is not quoted');
      const ve = text.indexOf(q, i + 1);
      if (ve < 0) fail('unclosed attribute value');
      el.attrs[attrName] = decodeEntities(text.slice(i + 1, ve));
      i = ve + 1;
    }
    if (stack.length) stack[stack.length - 1].children.push(el);
    if (el.end < 0) stack.push(el);
    else if (!stack.length) { root = el; file.children.push(el); }
  }
  if (stack.length) throw Object.assign(new Error(`XML: <${stack[stack.length - 1].name}> is never closed`), { offset: stack[stack.length - 1].start });
  if (!root) throw new Error('XML: no root element');
  return keepAll ? file : root;

  function pushText(t) {
    if (stack.length) stack[stack.length - 1].children.push(decodeEntities(t));
    else if (keepAll && t.trim()) aside('#text', i, i + t.length);
  }
  function skipDecl(at) {
    // <!DOCTYPE ...> may hold an internal subset in [ ].
    let depth = 0;
    for (let j = at + 2; j < n; j++) {
      if (text[j] === '[') depth++;
      else if (text[j] === ']') depth--;
      else if (text[j] === '>' && depth <= 0) return j + 1;
    }
    fail('unclosed declaration');
  }
}

/** Child elements, optionally only those with a given name. */
export const elements = (el, name) => el.children.filter((c) => typeof c === 'object' && (!name || c.name === name));
export const firstElement = (el, name) => elements(el, name)[0] ?? null;
export const textOf = (el) => el.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

/** The exact source text of a parsed element. */
export const sourceOf = (text, el) => text.slice(el.start, el.end);

/** Attributes as XML, in the given order; undefined and null values are left out. */
export function attrString(attrs) {
  return Object.entries(attrs).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
}

/** Format a coordinate: integers stay integers, other values keep at most 6 decimals. */
export function formatNumber(v) {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? '0' : String(r);
}

/** The number an attribute's text is, or NaN: also when there is none, where Number('') is 0. @param {string | undefined} text */
export const numberOfText = (text) => (text?.trim() === '' ? NaN : Number(text));

/** The number of a text that formatNumber, which multiplies by a million, can write back; NaN for any other. @param {string | undefined} text */
export const writableNumber = (text) => { const v = numberOfText(text); return Number.isFinite(v * 1e6) ? v : NaN; };
