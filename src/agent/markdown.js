// A small, safe reader for the Markdown the model writes in chat replies: the
// GitHub-flavoured subset a reply uses. Blocks: paragraphs, headings, fenced
// code, block quotes, bullet and numbered lists (nested by indent), tables
// (with column alignment), task items, GitHub's alerts and rules. Inline:
// **bold**, *italic*, ~~struck~~, `code`, [links](https://…), <https://…> and
// bare https:// addresses, character references (&amp;), <br>, <kbd>, <sub> and
// <sup>, and backslash escapes. A single line break inside a paragraph stays a
// line break. An image shows as a link with its words, so a reply makes the page
// ask no other site for anything. Where a reply and the GFM spec differ, what a
// model means wins: a bullet two spaces in is nested under "1.", a star after a
// letter or digit is a star (3*4*5), and --- under a line is a rule.
//
// Nothing is ever parsed as HTML: the parser builds a plain tree of
// { tag, children } and { text } nodes, and renderInto turns it into DOM nodes
// through createElement and textContent, from a fixed list of tags. Any other
// HTML in a reply, and one with an attribute, shows as text. A link becomes an anchor only for http, https and
// mailto addresses; any other scheme (javascript:, data:, a relative path)
// leaves its text as plain text.
//
// Replies stream in pieces and are parsed again on each piece, so an opening
// ** or ` with no closing one yet shows as plain text until its partner
// arrives, and a code fence with no closing fence yet runs to the end. Blocks
// that did not change keep their nodes, so a selection and a table scrolled
// sideways above the new text stay.
//
//   renderInto(el, text)         a reply's blocks
//   renderInline(el, text, opts) one line of agent text on a card; links: false inside a button
//   plainText(text)              the same line with the marks taken off

/**
 * @typedef {{ text: string }} MdText
 * @typedef {{ tag: string, children?: MdNode[], href?: string, start?: number, align?: string, lang?: string, checked?: boolean }} MdElement
 * @typedef {MdText | MdElement} MdNode
 */

const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,12})([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const DELIMITER_CELL = /^:?-+:?$/;
/** A year, or any long number, that a sentence's line happens to start with. */
const YEAR = /^ {0,3}\d{3,}[.)]/;
const UNDERLINE = /^ {0,3}={3,}[ \t]*$/;
const ALERT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;
const TASK = /^\[([ xX])\][ \t]+(?=\S)/;

/** Parse a reply into block nodes. */
export function parseMarkdown(text) {
  return blocks(String(text).replace(/\r\n?/g, '\n').split('\n'));
}

/** True if a line starts a block that ends a paragraph. */
function startsBlock(lines, i) {
  const s = lines[i];
  return FENCE.test(s) || HEADING.test(s) || RULE.test(s) || QUOTE.test(s) || (ITEM.test(s) && !YEAR.test(s)) || isTableStart(lines, i);
}

/** The cells of a table row, split on pipes outside code spans and escapes. */
function cells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out = [];
  let cur = '', tick = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '`') {
      let n = 1;
      while (s[i + n] === '`') n++;
      if (!tick) tick = n; else if (tick === n) tick = 0;
      cur += '`'.repeat(n); i += n - 1; continue;
    }
    if (c === '|' && !tick) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

function isTableStart(lines, i) {
  if (!lines[i]?.includes('|') || lines[i + 1] === undefined || !lines[i + 1].includes('-')) return false;
  const delim = cells(lines[i + 1]);
  return delim.every((c) => DELIMITER_CELL.test(c)) && delim.length === cells(lines[i]).length;
}

/** @returns {MdNode[]} */
function blocks(lines) {
  /** @type {MdNode[]} */
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }
    if ((m = FENCE.exec(line))) {
      const [, indent, fence, lang] = m;
      const body = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`).test(lines[i])) {
        body.push(lines[i].replace(new RegExp(`^ {0,${indent.length}}`), ''));
        i++;
      }
      i++;
      /** @type {MdElement} */
      const code = { tag: 'code', children: [{ text: body.join('\n') }] };
      if (lang) code.lang = lang;
      out.push({ tag: 'pre', children: [code] });
      continue;
    }
    if ((m = HEADING.exec(line))) { out.push({ tag: `h${m[1].length}`, children: parseInline(m[2] ?? '') }); i++; continue; }
    if (RULE.test(line)) { out.push({ tag: 'hr' }); i++; continue; }
    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || !startsBlock(lines, i))) body.push(lines[i++].replace(QUOTE, ''));
      const alert = ALERT.exec(body[0]);
      if (alert) body.splice(0, 1);
      /** @type {MdNode[]} */
      const label = alert ? [{ tag: 'p', children: [{ tag: 'strong', children: [{ text: alert[1][0].toUpperCase() + alert[1].slice(1).toLowerCase() }] }] }] : [];
      out.push({ tag: 'blockquote', children: [...label, ...blocks(body)] });
      continue;
    }
    if (isTableStart(lines, i)) { i = table(lines, i, out); continue; }
    if (ITEM.test(line)) { i = list(lines, i, out); continue; }
    if (UNDERLINE.test(lines[i + 1] ?? '')) { out.push({ tag: 'h1', children: parseInline(line.trim()) }); i += 2; continue; }
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) para.push(lines[i++].trim());
    out.push({ tag: 'p', children: parseInline(para.join('\n')) });
  }
  return out;
}

/** A table from its header row at lines[i]; returns the index after it. */
function table(lines, i, out) {
  const head = cells(lines[i]);
  const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
  const row = (list, tag) => ({
    tag: 'tr',
    children: head.map((_, k) => {
      /** @type {MdElement} */
      const cell = { tag, children: parseInline(list[k] ?? '') };
      if (align[k]) cell.align = align[k];
      return cell;
    }),
  });
  const body = [];
  i += 2;
  while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !FENCE.test(lines[i])) body.push(row(cells(lines[i++]), 'td'));
  /** @type {MdNode[]} */
  const parts = [{ tag: 'thead', children: [row(head, 'th')] }];
  if (body.length) parts.push({ tag: 'tbody', children: body });
  out.push({ tag: 'table', children: parts });
  return i;
}

/** The index of the first line at or after i that is not blank. @param {string[]} lines @param {number} i */
const filled = (lines, i) => { while (i < lines.length && !lines[i].trim()) i++; return i; };

/** A list from its first item at lines[i]; returns the index after it. */
function list(lines, i, out) {
  const first = ITEM.exec(lines[i]);
  const ordered = /\d/.test(first[2]);
  const indent = first[1].length;
  const items = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || m[1].length < indent || m[1].length > indent + 1 || /\d/.test(m[2]) !== ordered || RULE.test(lines[i])) break;
    // Continuation lines belong to the item when indented past its marker.
    const width = indent + m[2].length + Math.min(m[3].length || 1, 4);
    // An item two spaces in is nested, also under a marker that is wider ("1. "); the item's lines then start there.
    let cut = width;
    const nests = (/** @type {string} */ s, /** @type {number} */ lead) => lead >= indent + 2 && ITEM.test(s);
    const task = TASK.exec(m[4]);
    const body = [task ? m[4].slice(task[0].length) : m[4]];
    i++;
    while (i < lines.length) {
      const s = lines[i];
      const lead = s.length - s.trimStart().length;
      if (!s.trim()) {
        // A blank line ends the item unless the next line is indented into it.
        const at = filled(lines, i), next = lines[at] ?? '', to = next.length - next.trimStart().length;
        if (next && (to >= cut || nests(next, to))) { for (; i < at; i++) body.push(''); continue; }
        break;
      }
      if (lead < cut && nests(s, lead)) cut = lead;
      if (lead >= cut) { body.push(s.slice(cut)); i++; continue; }
      // A lazy line continues the item's paragraph, unless it starts a block.
      if (lead > indent || !startsBlock(lines, i)) {
        if (ITEM.test(s)) break;
        body.push(s.trim()); i++; continue;
      }
      break;
    }
    let kids = blocks(body);
    // A tight item holds its text directly, not in a paragraph.
    if (kids[0] && 'tag' in kids[0] && kids[0].tag === 'p') kids = [...(kids[0].children ?? []), ...kids.slice(1)];
    if (task) kids.unshift({ tag: 'input', checked: task[1] !== ' ' }, { text: ' ' });
    items.push({ tag: 'li', children: kids });
    // Blank lines between items keep the list going.
    const on = filled(lines, i);
    if (ITEM.exec(lines[on] ?? '')?.[1].length === indent) i = on;
  }
  /** @type {MdElement} */
  const node = { tag: ordered ? 'ol' : 'ul', children: items };
  const start = parseInt(first[2], 10);
  if (ordered && start !== 1) node.start = start;
  out.push(node);
  return i;
}

const PUNCT = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const BARE_URL = /^https?:\/\/[^\s<>]+/;
/** The character references a reply uses; any other name stays as written. */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '\u00d7', minus: '−', middot: '·', bull: '•', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', larr: '←', rarr: '→', uarr: '↑', darr: '↓', le: '≤', ge: '≥', ne: '≠' };

/** The text of a character reference, or null. @param {string} body what is between & and ; */
function reference(body) {
  if (body[0] !== '#') return Object.hasOwn(NAMED, body) ? NAMED[/** @type {keyof typeof NAMED} */ (body)] : null;
  const n = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : Number(body.slice(1));
  return n > 31 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : null;
}

/** A bare address without the punctuation that ends its sentence; a closing bracket stays if it opens in the address. @param {string} url */
function trimmedUrl(url) {
  // Counted once: a reply is parsed again on every streamed piece.
  let end = url.length, extra = url.split(')').length - url.split('(').length;
  for (; end; end--) {
    const last = url[end - 1];
    if (last === ')' && extra > 0) extra--;
    else if (!/[.,:;"'!?\]*_~]/.test(last)) break;
  }
  return url.slice(0, end);
}

/** Parse inline text into nodes. */
export function parseInline(text) {
  /** @type {MdNode[]} */
  const out = [];
  const push = (t) => {
    if (!t) return;
    const last = out.at(-1);
    if (last && !('tag' in last)) last.text += t; else out.push({ text: t });
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const rest = text.slice(i);
    let m, ref;
    if (c === '\\' && PUNCT.test(text[i + 1] ?? '')) { push(text[i + 1]); i += 2; continue; }
    if (c === '\\' && text[i + 1] === '\n') { i++; continue; }
    if (c === '\n') { out.push({ tag: 'br' }); i++; continue; }
    if (c === '&' && (m = /^&(#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-z]{2,8});/.exec(rest)) && (ref = reference(m[1])) !== null) { push(ref); i += m[0].length; continue; }
    if (c === '`') {
      const run = /^`+/.exec(rest)[0];
      const close = new RegExp(`(?<!\`)${run}(?!\`)`).exec(rest.slice(run.length));
      if (close) {
        let code = rest.slice(run.length, run.length + close.index).replace(/\n/g, ' ');
        if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
        out.push({ tag: 'code', children: [{ text: code }] });
        i += run.length * 2 + close.index;
        continue;
      }
      push(run); i += run.length; continue;
    }
    if (c === '!' && text[i + 1] === '[') {
      m = link(text.slice(i + 1));
      if (!m) { push('!['); i += 2; continue; }
      const words = m.label.trim() ? parseInline(m.label) : [{ text: 'image' }];
      if (m.href) out.push({ tag: 'a', href: m.href, children: words }); else out.push(...words);
      i += m.length + 1; continue;
    }
    if (c === '<' && (m = /^<br[ \t]*\/?>/i.exec(rest))) { out.push({ tag: 'br' }); i += m[0].length; continue; }
    if (c === '<' && (m = /^<(kbd|sub|sup)>([^<\n]+)<\/\1>/.exec(rest))) { out.push({ tag: m[1], children: parseInline(m[2]) }); i += m[0].length; continue; }
    if (c === '[' && (m = link(rest))) {
      if (m.href) out.push({ tag: 'a', href: m.href, children: parseInline(m.label) });
      else out.push(...parseInline(m.label));
      i += m.length; continue;
    }
    if (c === '<' && (m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/.exec(rest))) {
      out.push({ tag: 'a', href: m[1], children: [{ text: m[1].replace(/^mailto:/, '') }] }); i += m[0].length; continue;
    }
    if (c === 'h' && !/\w/.test(text[i - 1] ?? '') && (m = BARE_URL.exec(rest))) {
      const url = trimmedUrl(m[0]);
      if (/^https?:\/\/./.test(url)) { out.push({ tag: 'a', href: url, children: [{ text: url }] }); i += url.length; continue; }
    }
    if ((m = /^\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/.exec(rest))) { out.push({ tag: 'strong', children: [{ tag: 'em', children: parseInline(m[1]) }] }); i += m[0].length; continue; }
    if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest))) { out.push({ tag: 'strong', children: parseInline(m[1]) }); i += m[0].length; continue; }
    if (!/\w/.test(text[i - 1] ?? '') && (m = /^__(?=\S)([\s\S]*?\S)__(?!\w)/.exec(rest))) { out.push({ tag: 'strong', children: parseInline(m[1]) }); i += m[0].length; continue; }
    if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) { out.push({ tag: 'del', children: parseInline(m[1]) }); i += m[0].length; continue; }
    // *italic* needs a non-space after the opening star and before the closing
    // one, so "2 * 3 * 4" stays text, and no letter or digit before it, so 3*4*5 does,
    // and no slash after it, so the selector n/*/p* does;
    // _italic_ also needs a word edge after it, so m_light and n_alt stay text.
    if (!/\w/.test(text[i - 1] ?? '') && (m = /^\*(?=[^\s*/])((?:\*\*[^*]+\*\*|[^*])*?[^\s*])\*(?!\*)/.exec(rest))) { out.push({ tag: 'em', children: parseInline(m[1]) }); i += m[0].length; continue; }
    if (!/\w/.test(text[i - 1] ?? '') && (m = /^_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/.exec(rest))) { out.push({ tag: 'em', children: parseInline(m[1]) }); i += m[0].length; continue; }
    // Plain text up to the next character that could open a token.
    m = /^[\s\S][^\\\n`[<h*_~&!]*/.exec(rest);
    push(m[0]);
    i += m[0].length;
  }
  return out;
}

/** A [label](url "title") link at the start of s, or null. href is null when the address is not allowed. */
function link(s) {
  let depth = 0, end = -1;
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\') { k++; continue; }
    if (s[k] === '[') depth++;
    else if (s[k] === ']' && --depth === 0) { end = k; break; }
  }
  if (end < 0) return null;
  const m = /^\(\s*(<[^<>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/.exec(s.slice(end + 1));
  if (!m) return null;
  const url = m[1].replace(/^<|>$/g, '');
  return { label: s.slice(1, end), href: safeLinkHref(url), length: end + 1 + m[0].length };
}

/** The address if a link may point there (http, https, mailto), else null. */
export function safeLinkHref(url) {
  return /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(url) ? url : null;
}

const TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'blockquote', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'br', 'strong', 'em', 'del', 'a', 'kbd', 'sub', 'sup', 'input']);

/** Build DOM nodes for parsed nodes. */
function build(nodes, doc) {
  return nodes.map((n) => {
    if (!('tag' in n)) return doc.createTextNode(n.text);
    if (!TAGS.has(n.tag)) return doc.createTextNode('');
    const el = doc.createElement(n.tag);
    if (n.tag === 'a') {
      el.setAttribute('href', n.href);
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
    if (n.start !== undefined) el.setAttribute('start', String(n.start));
    if (n.align) el.className = `md-${n.align}`;
    if (n.lang) el.setAttribute('data-lang', n.lang);
    // A task's box shows its state and takes no click: the reply is the agent's.
    if (n.tag === 'input') {
      el.setAttribute('type', 'checkbox');
      el.setAttribute('disabled', '');
      el.setAttribute('aria-label', n.checked ? 'Done' : 'To do');
      if (n.checked) el.setAttribute('checked', '');
    }
    if (n.children?.length) el.append(...build(n.children, doc));
    if (n.tag !== 'table') return el;
    // A wide table scrolls in a box of its own, so the table stays a table to a screen reader.
    const box = doc.createElement('div');
    box.className = 'md-table';
    box.append(el);
    return box;
  });
}

/** What each element shows, block by block, so the next piece replaces only what changed. @type {WeakMap<object, string[]>} */
const shown = new WeakMap();

/** Show a reply in an element. `doc` is the document to build nodes in. */
export function renderInto(el, text, doc = el.ownerDocument) {
  const tree = parseMarkdown(text), keys = tree.map((n) => JSON.stringify(n)), had = shown.get(el) ?? [];
  let same = 0;
  if (el.childNodes?.length === had.length) while (same < had.length && had[same] === keys[same]) same++;
  shown.set(el, keys);
  if (!same) { el.replaceChildren(...build(tree, doc)); return; }
  while (el.childNodes.length > same) el.lastChild.remove();
  el.append(...build(tree.slice(same), doc));
}

/** The nodes with each link as its words, for text inside a button. @param {MdNode[]} nodes @returns {MdNode[]} */
const withoutLinks = (nodes) => nodes.flatMap((n) => (!('tag' in n) ? [n] : n.tag === 'a' ? withoutLinks(n.children ?? []) : [{ ...n, ...(n.children && { children: withoutLinks(n.children) }) }]));

/** Show one line of agent text in an element: its bold, code and links, no blocks. @param {any} el @param {string} text @param {{ links?: boolean }} [opts] @param {any} [doc] */
export function renderInline(el, text, { links = true } = {}, doc = el.ownerDocument) {
  const nodes = parseInline(String(text));
  el.replaceChildren(...build(links ? nodes : withoutLinks(nodes), doc));
}

/** One line of agent text with its marks taken off, where only text can show. @param {string} text @returns {string} */
export function plainText(text) {
  const read = (/** @type {MdNode[]} */ nodes) => nodes.map((n) => (!('tag' in n) ? n.text : n.tag === 'br' ? ' ' : read(n.children ?? []))).join('');
  return read(parseInline(String(text)));
}
